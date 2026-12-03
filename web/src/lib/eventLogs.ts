import type { AbiEvent } from "abitype";
import type { Address, Log, PublicClient } from "viem";

export interface FetchLogsPaginatedParams<TAbiEvent extends AbiEvent> {
  client: PublicClient;
  address: Address | Address[];
  event: TAbiEvent;
  fromBlock?: bigint | null;
  toBlock?: bigint;
  /** Tamanho padrão de cada janela (5.000 blocos — seguro para RPCs públicos Base Sepolia / Sepolia). */
  chunkSize?: bigint;
  /** Teto de janelas por consulta para evitar timeout na Vercel / 429 em RPC público. */
  maxChunks?: number;
}

export interface FetchLogsPaginatedResult<TAbiEvent extends AbiEvent> {
  logs: Log<bigint, number, false, TAbiEvent, true>[];
  scannedFromBlock: bigint;
  scannedToBlock: bigint;
  truncated: boolean;
  warning: string | null;
}

export interface FetchRawLogsPaginatedParams {
  client: PublicClient;
  addresses: Address[];
  deployedBlock?: bigint | null;
  /** Bloco superior da varredura (padrão: latestBlock). */
  toBlock?: bigint;
  /** Tamanho inicial de cada janela de blocos (padrão: 10.000 blocos). */
  chunkSize?: bigint;
  /** Número máximo de janelas recentes varridas a partir de `toBlock`. */
  maxChunks?: number;
  /**
   * Se true e a janela recente não alcançou `deployedBlock`, também busca a janela inicial
   * de deploy/seed (`deployedBlock .. deployedBlock + genesisSpan`) para garantir exibição das provas iniciais.
   */
  includeGenesisWindow?: boolean;
  genesisSpan?: bigint;
}

export interface FetchRawLogsPaginatedResult {
  logs: Log<bigint, number, false>[];
  latestBlock: bigint;
  scannedFromBlock: bigint;
  scannedToBlock: bigint;
  genesisIncluded: boolean;
  hasMoreHistory: boolean;
  nextBeforeBlock: bigint | null;
  warning: string | null;
}

const MIN_ADAPTIVE_CHUNK = 100n;
const MAX_TRANSIENT_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractErrorText(err: unknown): string {
  if (!err) return "";
  if (typeof err === "string") return err;
  if (err instanceof Error) {
    const anyErr = err as Error & {
      shortMessage?: string;
      details?: string;
      status?: number;
      code?: number;
      cause?: unknown;
    };
    return [
      anyErr.shortMessage,
      anyErr.details,
      anyErr.message,
      anyErr.status ? `HTTP ${anyErr.status}` : "",
      anyErr.code ? `code ${anyErr.code}` : "",
      anyErr.cause ? extractErrorText(anyErr.cause) : "",
    ]
      .filter(Boolean)
      .join(" | ");
  }
  return String(err);
}

/**
 * Detecta se o erro do RPC indica limite de range de blocos em `eth_getLogs`
 * (ex.: Base Sepolia `https://sepolia.base.org` retorna HTTP 413 / -32614 "limited to a 200 range").
 */
function detectRangeLimit(err: unknown): { isRangeError: boolean; suggestedChunk: bigint | null } {
  const text = extractErrorText(err);
  const lower = text.toLowerCase();

  const isRangeError =
    lower.includes("413") ||
    lower.includes("-32614") ||
    lower.includes("range") ||
    lower.includes("block span") ||
    lower.includes("more than") ||
    lower.includes("too many blocks") ||
    lower.includes("exceed") ||
    lower.includes("query returned more than") ||
    lower.includes("payload too large");

  if (!isRangeError) {
    return { isRangeError: false, suggestedChunk: null };
  }

  // Tenta extrair limite explícito como "limited to a 200 range" ou "max block range: 1000"
  const match =
    text.match(/limited to a\s+(\d+)\s+range/i) ??
    text.match(/max(?:imum)?(?:\s+block)?\s+range[^0-9]*(\d+)/i) ??
    text.match(/up to\s+(\d+)\s+blocks/i) ??
    text.match(/(\d+)\s+blocks?\s+limit/i);

  if (match?.[1]) {
    const parsed = BigInt(match[1]);
    if (parsed >= 50n && parsed <= 100_000n) {
      return { isRangeError: true, suggestedChunk: parsed };
    }
  }

  return { isRangeError: true, suggestedChunk: null };
}

function isTransientRpcError(err: unknown): boolean {
  const lower = extractErrorText(err).toLowerCase();
  return (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    lower.includes("timeout") ||
    lower.includes("timed out") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504") ||
    lower.includes("fetch failed") ||
    lower.includes("network")
  );
}

function dedupeAndSortLogs<T extends { blockNumber: bigint | null; logIndex: number | null; transactionHash: string | null }>(
  logs: T[],
): T[] {
  const seen = new Set<string>();
  const unique: T[] = [];
  for (const log of logs) {
    const key = `${log.transactionHash ?? ""}:${log.logIndex ?? -1}:${log.blockNumber?.toString() ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(log);
    }
  }
  unique.sort((a, b) => {
    const blockA = a.blockNumber ?? 0n;
    const blockB = b.blockNumber ?? 0n;
    if (blockA !== blockB) {
      return blockA > blockB ? -1 : 1;
    }
    return (b.logIndex ?? 0) - (a.logIndex ?? 0);
  });
  return unique;
}

/**
 * Leitor paginado de `eth_getLogs` para um único evento tipado, com redução adaptativa de janela
 * (até 100 blocos caso o RPC imponha limite estrito) e retry com backoff exponencial em HTTP 429/5xx.
 */
export async function fetchLogsPaginated<TAbiEvent extends AbiEvent>({
  client,
  address,
  event,
  fromBlock,
  toBlock,
  chunkSize = 5_000n,
  maxChunks = 12,
}: FetchLogsPaginatedParams<TAbiEvent>): Promise<
  FetchLogsPaginatedResult<TAbiEvent>
> {
  const safeChunkSize = chunkSize > 0n ? chunkSize : 5_000n;
  const safeMaxChunks = Math.max(1, maxChunks);

  const latestBlock = toBlock ?? (await client.getBlockNumber());
  const maxWindow = safeChunkSize * BigInt(safeMaxChunks);
  const windowFloor =
    latestBlock >= maxWindow ? latestBlock - maxWindow + 1n : 0n;

  const baseFrom =
    fromBlock !== undefined && fromBlock !== null && fromBlock >= 0n
      ? fromBlock
      : windowFloor;

  const effectiveFrom = baseFrom < windowFloor ? windowFloor : baseFrom;
  let truncated = baseFrom < windowFloor;
  let warning: string | null = truncated
    ? `Exibindo as ${safeMaxChunks} janelas mais recentes (${maxWindow.toLocaleString("pt-BR")} blocos).`
    : null;

  if (effectiveFrom > latestBlock) {
    return {
      logs: [],
      scannedFromBlock: latestBlock,
      scannedToBlock: latestBlock,
      truncated: false,
      warning: null,
    };
  }

  const collected: Log<bigint, number, false, TAbiEvent, true>[] = [];
  let cursorEnd = latestBlock;
  let activeChunkSize = safeChunkSize;
  let iterations = 0;
  let retriesOnCurrent = 0;
  const maxIterations = safeMaxChunks * 4;

  while (cursorEnd >= effectiveFrom && iterations < maxIterations) {
    iterations += 1;
    const cursorStart =
      cursorEnd >= activeChunkSize - 1n
        ? cursorEnd - activeChunkSize + 1n
        : 0n;
    const rangeStart =
      cursorStart < effectiveFrom ? effectiveFrom : cursorStart;

    try {
      const chunkLogs = await client.getLogs({
        address,
        event,
        fromBlock: rangeStart,
        toBlock: cursorEnd,
        strict: true,
      });

      retriesOnCurrent = 0;
      for (const log of chunkLogs) {
        collected.push(log);
      }

      if (rangeStart === 0n || rangeStart <= effectiveFrom) {
        break;
      }
      cursorEnd = rangeStart - 1n;
    } catch (err) {
      const rangeInfo = detectRangeLimit(err);
      if (rangeInfo.isRangeError && activeChunkSize > MIN_ADAPTIVE_CHUNK) {
        const nextChunk =
          rangeInfo.suggestedChunk && rangeInfo.suggestedChunk < activeChunkSize
            ? rangeInfo.suggestedChunk
            : activeChunkSize / 2n;
        activeChunkSize =
          nextChunk < MIN_ADAPTIVE_CHUNK ? MIN_ADAPTIVE_CHUNK : nextChunk;
        continue;
      }

      if (isTransientRpcError(err) && retriesOnCurrent < MAX_TRANSIENT_RETRIES) {
        retriesOnCurrent += 1;
        await sleep(350 * 2 ** (retriesOnCurrent - 1));
        continue;
      }

      truncated = true;
      warning = `Leitura parcial de eventos: o provedor RPC interrompeu a varredura próximo ao bloco #${cursorEnd.toLocaleString("pt-BR")}.`;
      break;
    }
  }

  return {
    logs: dedupeAndSortLogs(collected),
    scannedFromBlock: cursorEnd > effectiveFrom ? cursorEnd : effectiveFrom,
    scannedToBlock: latestBlock,
    truncated,
    warning,
  };
}

/**
 * Varredura paginada multi-contrato em uma única fila sequencial de `eth_getLogs`:
 * - Evita rajadas paralelas (429) contra RPCs públicos.
 * - Adapta dinamicamente o tamanho do bloco em erros 413/-32614 (até 100 blocos).
 * - Faz retry com backoff exponencial em erros transitórios (429/502/503/timeout).
 * - Opcionalmente complementa com a janela inicial de deploy (`deployedBlock`) para que
 *   eventos históricos confirmados (seed + provas iniciais) apareçam de forma consistente.
 */
export async function fetchProtocolRawLogsPaginated({
  client,
  addresses,
  deployedBlock,
  toBlock,
  chunkSize = 10_000n,
  maxChunks = 5,
  includeGenesisWindow = true,
  genesisSpan = 35_000n,
}: FetchRawLogsPaginatedParams): Promise<FetchRawLogsPaginatedResult> {
  const cleanAddresses = Array.from(new Set(addresses));
  const latestBlock = await client.getBlockNumber();
  const scanTop = toBlock !== undefined && toBlock < latestBlock ? toBlock : latestBlock;

  if (cleanAddresses.length === 0) {
    return {
      logs: [],
      latestBlock,
      scannedFromBlock: scanTop,
      scannedToBlock: scanTop,
      genesisIncluded: false,
      hasMoreHistory: false,
      nextBeforeBlock: null,
      warning: null,
    };
  }

  const floorBlock =
    deployedBlock !== undefined && deployedBlock !== null && deployedBlock >= 0n
      ? deployedBlock
      : 0n;

  if (scanTop < floorBlock) {
    return {
      logs: [],
      latestBlock,
      scannedFromBlock: floorBlock,
      scannedToBlock: floorBlock,
      genesisIncluded: true,
      hasMoreHistory: false,
      nextBeforeBlock: null,
      warning: null,
    };
  }

  let activeChunkSize = chunkSize > 0n ? chunkSize : 10_000n;
  const safeMaxChunks = Math.max(1, maxChunks);
  const collected: Log<bigint, number, false>[] = [];
  let warning: string | null = null;

  const scanRangeReverse = async (
    rangeTop: bigint,
    rangeBottom: bigint,
    chunkBudget: number,
  ): Promise<{ reachedBottom: boolean; lowestScanned: bigint }> => {
    let cursorEnd = rangeTop;
    let lowestScanned = rangeTop;
    let chunksDone = 0;
    let iterations = 0;
    let retriesOnCurrent = 0;
    const maxIterations = chunkBudget * 4;

    while (
      cursorEnd >= rangeBottom &&
      chunksDone < chunkBudget &&
      iterations < maxIterations
    ) {
      iterations += 1;
      const candidateStart =
        cursorEnd >= activeChunkSize - 1n
          ? cursorEnd - activeChunkSize + 1n
          : 0n;
      const rangeStart =
        candidateStart < rangeBottom ? rangeBottom : candidateStart;

      try {
        const chunkLogs = await client.getLogs({
          address: cleanAddresses,
          fromBlock: rangeStart,
          toBlock: cursorEnd,
        });

        retriesOnCurrent = 0;
        chunksDone += 1;
        lowestScanned = rangeStart;
        for (const log of chunkLogs) {
          collected.push(log as Log<bigint, number, false>);
        }

        if (rangeStart === 0n || rangeStart <= rangeBottom) {
          return { reachedBottom: true, lowestScanned: rangeStart };
        }
        cursorEnd = rangeStart - 1n;
      } catch (err) {
        const rangeInfo = detectRangeLimit(err);
        if (rangeInfo.isRangeError && activeChunkSize > MIN_ADAPTIVE_CHUNK) {
          const nextChunk =
            rangeInfo.suggestedChunk && rangeInfo.suggestedChunk < activeChunkSize
              ? rangeInfo.suggestedChunk
              : activeChunkSize / 2n;
          activeChunkSize =
            nextChunk < MIN_ADAPTIVE_CHUNK ? MIN_ADAPTIVE_CHUNK : nextChunk;
          continue;
        }

        if (isTransientRpcError(err) && retriesOnCurrent < MAX_TRANSIENT_RETRIES) {
          retriesOnCurrent += 1;
          await sleep(350 * 2 ** (retriesOnCurrent - 1));
          continue;
        }

        warning =
          "Algumas janelas de blocos foram limitadas pelo RPC público; exibindo os eventos já recuperados.";
        return { reachedBottom: false, lowestScanned };
      }
    }

    return {
      reachedBottom: lowestScanned <= rangeBottom,
      lowestScanned,
    };
  };

  // 1. Varredura reversa a partir do bloco mais recente (ou cursor `toBlock`)
  const recentResult = await scanRangeReverse(scanTop, floorBlock, safeMaxChunks);

  // 2. Se estamos na carga inicial e a janela recente não alcançou o bloco de deploy,
  //    também inclui a janela de deploy/seed para exibir provas e eventos confirmados.
  let genesisIncluded = recentResult.reachedBottom;
  if (
    includeGenesisWindow &&
    !recentResult.reachedBottom &&
    deployedBlock !== undefined &&
    deployedBlock !== null &&
    recentResult.lowestScanned > deployedBlock
  ) {
    const genesisTopCandidate = deployedBlock + genesisSpan;
    const genesisTop =
      genesisTopCandidate < recentResult.lowestScanned
        ? genesisTopCandidate
        : recentResult.lowestScanned - 1n;

    if (genesisTop >= deployedBlock) {
      await scanRangeReverse(genesisTop, deployedBlock, 4);
      genesisIncluded = true;
    }
  }

  const hasMoreHistory =
    !recentResult.reachedBottom && recentResult.lowestScanned > floorBlock;
  const nextBeforeBlock = hasMoreHistory ? recentResult.lowestScanned - 1n : null;

  return {
    logs: dedupeAndSortLogs(collected),
    latestBlock,
    scannedFromBlock: recentResult.lowestScanned,
    scannedToBlock: scanTop,
    genesisIncluded,
    hasMoreHistory,
    nextBeforeBlock,
    warning,
  };
}
