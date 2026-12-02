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

/**
 * Leitor paginado de `eth_getLogs` em janelas fixas (`chunkSize`, padrão 5.000 blocos),
 * iniciando em `fromBlock` (normalmente `deployedBlock`, limitado a `maxChunks` janelas recentes).
 *
 * Em caso de erro de limite de range ou HTTP 429 em um chunk, reduz a janela ou encerra
 * graciosamente retornando os logs já coletados sem derrubar a interface.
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
    ? `Exibindo as ${safeMaxChunks} janelas mais recentes (${maxWindow.toLocaleString("pt-BR")} blocos) para respeitar limites do RPC público.`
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
  const maxIterations = safeMaxChunks * 3; // Permite subdivisões se o RPC exigir janela menor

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

      for (const log of chunkLogs) {
        collected.push(log);
      }

      if (rangeStart === 0n || rangeStart <= effectiveFrom) {
        break;
      }
      cursorEnd = rangeStart - 1n;
    } catch (err) {
      // Se o RPC reclamar de limite de blocos/429, reduz o chunk e tenta uma vez antes de parar graciosamente
      if (activeChunkSize > 1_000n) {
        activeChunkSize = activeChunkSize / 2n;
        continue;
      }

      truncated = true;
      const errMsg = err instanceof Error ? err.message : String(err);
      warning = `Leitura parcial de eventos (limite de RPC atingido após bloco #${cursorEnd.toString()}): ${errMsg.slice(0, 120)}`;
      break;
    }
  }

  // Ordena do mais recente para o mais antigo (bloco desc, logIndex desc)
  collected.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) {
      return a.blockNumber > b.blockNumber ? -1 : 1;
    }
    return b.logIndex - a.logIndex;
  });

  return {
    logs: collected,
    scannedFromBlock: effectiveFrom,
    scannedToBlock: latestBlock,
    truncated,
    warning,
  };
}
