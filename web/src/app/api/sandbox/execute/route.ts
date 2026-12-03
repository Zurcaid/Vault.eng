import { NextRequest, NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  fallback,
  http,
  isAddress,
  isHex,
  keccak256,
  maxUint256,
  stringToHex,
  zeroHash,
  type Account,
  type Address,
  type Chain,
  type Hash,
  type Hex,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { anvil, baseSepolia, sepolia } from "viem/chains";
import {
  ComplianceEngineAbi,
  IdentityRegistryAbi,
  ProtocolTimelockAbi,
  RegulatedTokenAbi,
  ReserveAttestationAbi,
  SecondaryMarketAbi,
} from "@/abi";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  DEFAULT_RPC_URLS,
  ETH_SEPOLIA_CHAIN_ID,
  FALLBACK_RPC_URLS,
  isAnvilEnabled,
  type SupportedChainId,
} from "@/config/chains";
import {
  getContractsForChain,
  getDemoWalletsForChain,
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import {
  DEMO_WALLET_IDS,
  type RegulatedTokenSymbol,
  type SandboxExecuteResponse,
  type SandboxPersonaId,
} from "@/lib/protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MIN_DURATION_SECONDS = 60n;
const MAX_DURATION_SECONDS = 30n * 86_400n;
const MAX_LOCKUP_SECONDS = 30n * 86_400n;
const MIN_KYC_DAYS = 1n;
const MAX_KYC_DAYS = 730n;
const RESERVE_ATTESTATION_PRESETS = new Set([
  "HEALTHY_100",
  "HEALTHY_120",
  "DEFICIT_95",
]);
const RESERVE_VALIDITY_SECONDS = 30n * 86_400n;
const PROTECTED_BASE_JURISDICTIONS = new Set([76, 620, 276]);
const ALLOWED_REVOKE_REASONS = new Set<string>([
  "DEMO_REVOKED_WALLET",
  "SANDBOX_DEMO_REVOCATION",
  ...DEMO_WALLET_IDS.map((id) => `DEMO_REVOKE_${id}`),
]);

// Fallback do mnemônico público do Anvil permitido EXCLUSIVAMENTE em chainId === 31337.
const ANVIL_DEFAULT_MNEMONIC =
  "test test test test test test test test test test test junk";

const ALLOWED_CHAIN_MAP: Readonly<Record<number, Chain>> = {
  [ANVIL_CHAIN_ID]: anvil,
  [BASE_SEPOLIA_CHAIN_ID]: baseSepolia,
  [ETH_SEPOLIA_CHAIN_ID]: sepolia,
};

// -----------------------------------------------------------------------------
// Rate Limit em memória por IP (máx. 20 execuções/min; 3/min para forceDirect)
// -----------------------------------------------------------------------------
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const FORCE_DIRECT_MAX_REQUESTS = 3;
const MAX_TRACKED_IPS = 200;

const ipBuckets = new Map<string, number[]>();
const forceDirectIpBuckets = new Map<string, number[]>();

function pruneExpiredBuckets(
  buckets: Map<string, number[]>,
  windowStart: number,
): void {
  if (buckets.size <= MAX_TRACKED_IPS) return;
  for (const [trackedIp, tsList] of buckets.entries()) {
    const active = tsList.filter((ts) => ts > windowStart);
    if (active.length === 0) {
      buckets.delete(trackedIp);
    } else if (active.length !== tsList.length) {
      buckets.set(trackedIp, active);
    }
  }
}

function checkBucketRateLimit(
  buckets: Map<string, number[]>,
  ip: string,
  maxRequests: number,
): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  pruneExpiredBuckets(buckets, windowStart);

  const timestamps = (buckets.get(ip) ?? []).filter((ts) => ts > windowStart);

  if (timestamps.length >= maxRequests) {
    const oldest = timestamps[0] ?? now;
    const retryAfterSec = Math.max(
      1,
      Math.ceil((oldest + RATE_LIMIT_WINDOW_MS - now) / 1000),
    );
    buckets.set(ip, timestamps);
    return { allowed: false, retryAfterSec };
  }

  timestamps.push(now);
  buckets.set(ip, timestamps);
  return { allowed: true, retryAfterSec: 0 };
}

function checkRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  return checkBucketRateLimit(ipBuckets, ip, RATE_LIMIT_MAX_REQUESTS);
}

function checkForceDirectRateLimit(ip: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  return checkBucketRateLimit(
    forceDirectIpBuckets,
    ip,
    FORCE_DIRECT_MAX_REQUESTS,
  );
}

function resolveAllowedRevokeReason(rawReason: unknown): string | null {
  if (rawReason === undefined || rawReason === null) {
    return "SANDBOX_DEMO_REVOCATION";
  }
  if (typeof rawReason !== "string") {
    return null;
  }
  const trimmed = rawReason.trim();
  if (trimmed.length === 0) {
    return "SANDBOX_DEMO_REVOCATION";
  }
  return ALLOWED_REVOKE_REASONS.has(trimmed) ? trimmed : null;
}

function getClientIp(req: NextRequest): string {
  const vercelForwarded = req.headers.get("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = vercelForwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  return "127.0.0.1";
}

// -----------------------------------------------------------------------------
// Fila / Mutex em memória por (chainId, signerAddress) para evitar colisão de nonce
// -----------------------------------------------------------------------------
const signerQueues = new Map<string, Promise<unknown>>();

async function withSignerLock<T>(
  chainId: number,
  signerAddress: Address,
  task: () => Promise<T>,
): Promise<T> {
  const key = `${chainId}:${signerAddress.toLowerCase()}`;
  const previous = signerQueues.get(key) ?? Promise.resolve();

  let releaseCurrent!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });

  const nextChain = previous.then(() => currentGate);
  signerQueues.set(key, nextChain);

  await previous;
  try {
    return await task();
  } finally {
    releaseCurrent();
    if (signerQueues.get(key) === nextChain) {
      signerQueues.delete(key);
    }
  }
}

// -----------------------------------------------------------------------------
// Resolução de RPC e Contas (100% Server-Side)
// -----------------------------------------------------------------------------
function getServerRpcUrls(chainId: SupportedChainId): string[] {
  const candidates: string[] = [];
  if (chainId === BASE_SEPOLIA_CHAIN_ID) {
    const envPrimary =
      process.env.BASE_SEPOLIA_RPC_URL?.trim() ||
      process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL?.trim();
    if (envPrimary) candidates.push(envPrimary);
  } else if (chainId === ETH_SEPOLIA_CHAIN_ID) {
    const envPrimary =
      process.env.ETH_SEPOLIA_RPC_URL?.trim() ||
      process.env.NEXT_PUBLIC_ETH_SEPOLIA_RPC_URL?.trim();
    if (envPrimary) candidates.push(envPrimary);
  } else {
    candidates.push(
      process.env.ANVIL_RPC_URL?.trim() || DEFAULT_RPC_URLS[ANVIL_CHAIN_ID],
    );
  }

  for (const url of FALLBACK_RPC_URLS[chainId]) {
    if (!candidates.includes(url)) {
      candidates.push(url);
    }
  }
  return candidates;
}

function createServerTransport(chainId: SupportedChainId) {
  const urls = getServerRpcUrls(chainId);
  if (urls.length <= 1) {
    return http(urls[0], { timeout: 20_000 });
  }
  return fallback(
    urls.map((url) => http(url, { timeout: 20_000 })),
    { rank: false, retryCount: 2 },
  );
}

function stripWrappingQuotes(raw: string | undefined): string {
  if (!raw) return "";
  return raw.trim().replace(/^["']|["']$/g, "").trim();
}

function normalizePrivateKey(raw: string, label = "DEPLOYER_PRIVATE_KEY"): `0x${string}` {
  const trimmed = stripWrappingQuotes(raw);
  const prefixed = trimmed.startsWith("0x") || trimmed.startsWith("0X")
    ? (`0x${trimmed.slice(2)}` as `0x${string}`)
    : (`0x${trimmed}` as `0x${string}`);
  if (!/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
    throw new Error(`${label} possui formato hexadecimal inválido.`);
  }
  return prefixed;
}

function resolveMnemonic(chainId: SupportedChainId): string {
  const envMnemonic = stripWrappingQuotes(process.env.DEMO_MNEMONIC);
  if (envMnemonic) {
    return envMnemonic;
  }
  if (chainId === ANVIL_CHAIN_ID) {
    return ANVIL_DEFAULT_MNEMONIC;
  }
  throw new Error("DEMO_MNEMONIC não configurado no servidor para esta rede.");
}

function deriveAdminAccount(chainId: SupportedChainId): Account {
  const envPk = stripWrappingQuotes(process.env.DEPLOYER_PRIVATE_KEY);
  if (envPk) {
    return privateKeyToAccount(normalizePrivateKey(envPk, "DEPLOYER_PRIVATE_KEY"));
  }
  if (chainId === ANVIL_CHAIN_ID) {
    return mnemonicToAccount(ANVIL_DEFAULT_MNEMONIC, { addressIndex: 0 });
  }
  throw new Error(
    "DEPLOYER_PRIVATE_KEY não configurado no servidor para esta rede.",
  );
}

type SegregatedOperationalRole =
  | "ADMIN"
  | "COMPLIANCE"
  | "ISSUER"
  | "GOVERNANCE"
  | "ATTESTER";

const SEGREGATED_ROLE_CONFIG: Record<
  Exclude<SegregatedOperationalRole, "ADMIN">,
  { envVar: string; hdIndex: number; label: string }
> = {
  COMPLIANCE: { envVar: "COMPLIANCE_PRIVATE_KEY", hdIndex: 10, label: "COMPLIANCE_ROLE" },
  ISSUER: { envVar: "ISSUER_PRIVATE_KEY", hdIndex: 11, label: "ISSUER_ROLE" },
  GOVERNANCE: { envVar: "GOVERNANCE_PRIVATE_KEY", hdIndex: 12, label: "GOVERNANCE / PAUSER" },
  ATTESTER: { envVar: "ATTESTER_PRIVATE_KEY", hdIndex: 13, label: "ATTESTER_ROLE" },
};

function deriveRoleAccount(
  chainId: SupportedChainId,
  role: SegregatedOperationalRole,
): Account {
  if (role === "ADMIN") {
    return deriveAdminAccount(chainId);
  }
  const cfg = SEGREGATED_ROLE_CONFIG[role];
  const envPk = stripWrappingQuotes(process.env[cfg.envVar]);
  if (envPk) {
    return privateKeyToAccount(normalizePrivateKey(envPk, cfg.envVar));
  }
  const mnemonic = resolveMnemonic(chainId);
  return mnemonicToAccount(mnemonic, { addressIndex: cfg.hdIndex });
}

function derivePersonaAccount(
  chainId: SupportedChainId,
  persona: SandboxPersonaId,
): Account {
  if (persona === "ADMIN") {
    return deriveAdminAccount(chainId);
  }

  const walletIndex = DEMO_WALLET_IDS.indexOf(persona) + 1;
  if (walletIndex < 1 || walletIndex > 9) {
    throw new Error(`Persona '${String(persona)}' inválida.`);
  }

  const mnemonic = resolveMnemonic(chainId);
  return mnemonicToAccount(mnemonic, { addressIndex: walletIndex });
}

function sanitizeTechnicalReason(raw: unknown, fallbackReason: string): string {
  if (typeof raw !== "string") return fallbackReason;
  const cleaned = raw.trim().replace(/[^\w\s:.,/%()-]/g, "").slice(0, 96).trim();
  return cleaned.length > 0 ? cleaned : fallbackReason;
}

function resolveTokenAddress(
  chainId: SupportedChainId,
  token: string,
): { address: Address; symbol: RegulatedTokenSymbol } | null {
  const contracts = getContractsForChain(chainId);
  const upper = token.trim().toUpperCase();
  if (upper === "EURT" && contracts.eurt) {
    return { address: contracts.eurt, symbol: "EURt" };
  }
  if (upper === "USDT" && contracts.usdt) {
    return { address: contracts.usdt, symbol: "USDt" };
  }
  if (upper === "GBPT" && contracts.gbpt) {
    return { address: contracts.gbpt, symbol: "GBPt" };
  }
  return null;
}

function resolveWalletOrPersonaAddress(
  chainId: SupportedChainId,
  value: unknown,
): Address | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (isAddress(trimmed)) {
    return trimmed as Address;
  }
  const upper = trimmed.toUpperCase();
  const demoWallets = getDemoWalletsForChain(chainId);
  if (demoWallets && upper in demoWallets) {
    return demoWallets[upper as keyof typeof demoWallets];
  }
  return null;
}

function resolveDemoWalletOnly(
  chainId: SupportedChainId,
  value: unknown,
): Address | null {
  if (typeof value !== "string") return null;
  const demoWallets = getDemoWalletsForChain(chainId);
  if (!demoWallets) return null;

  const trimmed = value.trim();
  const upper = trimmed.toUpperCase();
  if (upper in demoWallets) {
    return demoWallets[upper as keyof typeof demoWallets];
  }

  if (isAddress(trimmed)) {
    const lower = trimmed.toLowerCase();
    for (const id of DEMO_WALLET_IDS) {
      if (demoWallets[id]?.toLowerCase() === lower) {
        return demoWallets[id];
      }
    }
  }
  return null;
}

function parseAtomicBigInt(value: unknown): bigint | null {
  let parsed: bigint | null = null;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  ) {
    parsed = BigInt(value);
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{1,78}$/.test(trimmed)) {
      parsed = BigInt(trimmed);
    }
  }
  if (parsed === null || parsed < 0n || parsed > maxUint256) {
    return null;
  }
  return parsed;
}

function parsePositiveId(value: unknown): bigint | null {
  const parsed = parseAtomicBigInt(value);
  if (parsed === null || parsed <= 0n) return null;
  return parsed;
}

function jsonError(
  message: string,
  status = 400,
  extra?: Partial<SandboxExecuteResponse>,
) {
  const payload: SandboxExecuteResponse = {
    ok: false,
    txHash: null,
    receiptStatus: "error",
    explorerUrl: null,
    decodedError: null,
    message,
    ...extra,
  };
  return NextResponse.json(payload, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

// -----------------------------------------------------------------------------
// Handler Principal POST /api/sandbox/execute
// -----------------------------------------------------------------------------
export async function POST(req: NextRequest) {
  // 1. Trava SANDBOX_ENABLED estritamente server-side
  if (process.env.SANDBOX_ENABLED !== "true") {
    return jsonError(
      "Modo Sandbox desabilitado no servidor. Conecte sua própria carteira MetaMask ou habilite SANDBOX_ENABLED=true.",
      403,
    );
  }

  // 2. Rate Limit em memória por IP (20 req/min)
  const ip = getClientIp(req);
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        ok: false,
        txHash: null,
        receiptStatus: "error",
        explorerUrl: null,
        decodedError: null,
        message: `Limite de taxa do Modo Sandbox atingido (20 execuções/minuto). Aguarde ${rate.retryAfterSec}s e tente novamente.`,
      } satisfies SandboxExecuteResponse,
      {
        status: 429,
        headers: {
          "Retry-After": String(rate.retryAfterSec),
          "Cache-Control": "no-store",
        },
      },
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return jsonError("Corpo JSON deve ser um objeto válido.", 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonError("Corpo JSON inválido.", 400);
  }

  // 3. Validação estrita de chainId (NUNCA mainnet; Anvil 31337 exige NEXT_PUBLIC_ENABLE_ANVIL=true)
  const rawChainId = Number(body.chainId);
  if (rawChainId === ANVIL_CHAIN_ID && !isAnvilEnabled()) {
    return jsonError(
      "A rede local Anvil (31337) está desabilitada neste ambiente.",
      403,
    );
  }
  const chain = ALLOWED_CHAIN_MAP[rawChainId];
  if (!chain) {
    return jsonError(
      `Chain ID ${String(body.chainId)} não permitido no Sandbox. Redes autorizadas: ${isAnvilEnabled() ? "31337, " : ""}84532, 11155111.`,
      400,
    );
  }
  const chainId = rawChainId as SupportedChainId;

  const action = typeof body.action === "string" ? body.action.trim() : "";

  const ADMIN_ACTION_ROLE_MAP: Readonly<Record<string, SegregatedOperationalRole>> = {
    revokeIdentity: "COMPLIANCE",
    approveIdentity: "COMPLIANCE",
    upsertIdentity: "COMPLIANCE",
    renewKyc: "COMPLIANCE",
    setLockup: "COMPLIANCE",
    setJurisdictionAllowed: "COMPLIANCE",
    togglePause: "GOVERNANCE",
    scheduleGovernanceOp: "GOVERNANCE",
    executeGovernanceOp: "GOVERNANCE",
    publishAttestation: "ATTESTER",
  };

  const ADMIN_ACTIONS = new Set(Object.keys(ADMIN_ACTION_ROLE_MAP));

  const USER_ACTIONS = new Set([
    "transfer",
    "auditTransferAttempt",
    "checkAndEnforceReserve",
    "createOffer",
    "submitBid",
    "acceptBid",
    "cancelOffer",
    "expireOffer",
    "cancelBid",
    "rejectBid",
    "refundBid",
  ]);

  if (!ADMIN_ACTIONS.has(action) && !USER_ACTIONS.has(action)) {
    return jsonError(
      `Ação '${action || "vazia"}' não está na whitelist oficial do Sandbox.`,
      400,
    );
  }

  // Rejeita explicitamente tentativas de executar ações administrativas com persona não-ADMIN (HTTP 403)
  if (
    ADMIN_ACTIONS.has(action) &&
    typeof body.persona === "string" &&
    body.persona.trim().length > 0 &&
    body.persona.trim().toUpperCase() !== "ADMIN"
  ) {
    return jsonError(
      `A ação administrativa '${action}' é restrita exclusivamente à persona 'ADMIN'.`,
      403,
    );
  }

  const requestedPersona = ADMIN_ACTIONS.has(action)
    ? ("ADMIN" as SandboxPersonaId)
    : ((typeof body.persona === "string"
        ? body.persona.trim().toUpperCase()
        : action === "auditTransferAttempt" || action === "checkAndEnforceReserve"
          ? "ADMIN"
          : "W1") as SandboxPersonaId);

  // FIN-01: bloqueia persona ADMIN em ações de usuário (transfer e mercado secundário),
  // permitindo ADMIN exclusivamente em ADMIN_ACTIONS, auditTransferAttempt e checkAndEnforceReserve.
  const allowsAdminPersona =
    ADMIN_ACTIONS.has(action) ||
    action === "auditTransferAttempt" ||
    action === "checkAndEnforceReserve";
  if (!allowsAdminPersona) {
    if (requestedPersona === "ADMIN") {
      return jsonError(
        "A persona 'ADMIN' é restrita a ações administrativas, auditoria e watchdog. Para transferências e mercado secundário no Modo Sandbox, utilize W1..W9.",
        403,
      );
    }
    if (
      !DEMO_WALLET_IDS.includes(
        requestedPersona as (typeof DEMO_WALLET_IDS)[number],
      )
    ) {
      return jsonError(
        `Persona '${String(requestedPersona)}' inválida para '${action}'. Utilize W1..W9.`,
        400,
      );
    }
  } else if (
    requestedPersona !== "ADMIN" &&
    !DEMO_WALLET_IDS.includes(
      requestedPersona as (typeof DEMO_WALLET_IDS)[number],
    )
  ) {
    return jsonError(
      `Persona '${String(requestedPersona)}' inválida para '${action}'. Utilize W1..W9 ou ADMIN.`,
      400,
    );
  }

  // FIN-02: valida whitelist estrita de `reason` em `revokeIdentity` (Zero PII) antes de RPC/deploy
  let validatedRevokeReason: string | null = null;
  if (action === "revokeIdentity") {
    validatedRevokeReason = resolveAllowedRevokeReason(body.reason);
    if (!validatedRevokeReason) {
      return jsonError(
        "Motivo de revogação não permitido no Modo Sandbox (Zero PII). Utilize apenas códigos técnicos pré-aprovados (DEMO_REVOKED_WALLET, SANDBOX_DEMO_REVOCATION ou DEMO_REVOKE_W1..W9).",
        400,
      );
    }
  }

  // FIN-02: rate limit dedicado para `forceDirect: true` (3 execuções/minuto por IP)
  if (body.forceDirect === true && (action === "transfer" || action === "acceptBid")) {
    const forceRate = checkForceDirectRateLimit(ip);
    if (!forceRate.allowed) {
      return NextResponse.json(
        {
          ok: false,
          txHash: null,
          receiptStatus: "error",
          explorerUrl: null,
          decodedError: null,
          message: `Limite de taxa para Teste de Burla (forceDirect) atingido (3 execuções/minuto). Aguarde ${forceRate.retryAfterSec}s e tente novamente.`,
        } satisfies SandboxExecuteResponse,
        {
          status: 429,
          headers: {
            "Retry-After": String(forceRate.retryAfterSec),
            "Cache-Control": "no-store",
          },
        },
      );
    }
  }

  if (!isCoreProtocolDeployed(chainId)) {
    return jsonError(
      `Os contratos oficiais do protocolo ainda não estão registrados para a rede ${chain.name} (${chainId}).`,
      400,
    );
  }

  const contracts = getContractsForChain(chainId);

  const adminRoleForAction = ADMIN_ACTION_ROLE_MAP[action];
  let account: Account;
  let signerRoleLabel: string | undefined;
  try {
    if (adminRoleForAction) {
      account = deriveRoleAccount(chainId, adminRoleForAction);
      signerRoleLabel =
        adminRoleForAction === "ADMIN"
          ? "DEFAULT_ADMIN_ROLE"
          : SEGREGATED_ROLE_CONFIG[adminRoleForAction].label;
    } else {
      account = derivePersonaAccount(chainId, requestedPersona);
    }
  } catch (err) {
    return jsonError(
      err instanceof Error ? err.message : "Falha ao resolver assinante Sandbox.",
      500,
    );
  }

  const transport = createServerTransport(chainId);
  const publicClient = createPublicClient({
    chain,
    transport,
    pollingInterval: 1_500,
  });

  // Watchdog (checkAndEnforceReserve) é permissionless: caso a persona sintética escolhida
  // (ex.: W3, W4, W7, W8, W9) não tenha saldo de ETH para gás na testnet, usa o assinante ADMIN financiado.
  let effectivePersona: SandboxPersonaId = requestedPersona;
  let watchdogRelayedByAdmin = false;
  if (action === "checkAndEnforceReserve" && requestedPersona !== "ADMIN") {
    try {
      const balance = await publicClient.getBalance({ address: account.address });
      if (balance < 50_000_000_000_000n) {
        account = deriveAdminAccount(chainId);
        effectivePersona = "ADMIN";
        watchdogRelayedByAdmin = true;
      }
    } catch {
      // Se a consulta de saldo falhar, segue com a conta original
    }
  }

  const walletClient = createWalletClient({ account, chain, transport });

  const tokenSymbolContext =
    typeof body.token === "string" ? body.token : "EURt";

  // Serializa transações concorrentes por (chainId, signerAddress) com nonce fresco ("pending")
  return withSignerLock(chainId, account.address, async () => {
    const getFreshNonce = () =>
      publicClient.getTransactionCount({
        address: account.address,
        blockTag: "pending",
      });

    const getChainTimestamp = async (): Promise<bigint> => {
      const latestBlock = await publicClient.getBlock({ blockTag: "latest" });
      const wallTs = BigInt(Math.floor(Date.now() / 1000));
      return latestBlock.timestamp > wallTs ? latestBlock.timestamp : wallTs;
    };

    try {
      // =======================================================================
      // 1. TRANSFER (com suporte a forceDirect=true para provar revert on-chain)
      // =======================================================================
      if (action === "transfer") {
        const tokenMeta = resolveTokenAddress(
          chainId,
          String(body.token ?? "EURt"),
        );
        const to = resolveWalletOrPersonaAddress(chainId, body.to);
        const amount = parseAtomicBigInt(body.amount);
        const forceDirect = body.forceDirect === true;

        if (!tokenMeta) return jsonError("Token inválido (use EURt, USDt ou GBPt).");
        if (!to) return jsonError("Endereço de destino inválido.");
        if (amount === null) return jsonError("Valor (amount) inválido.");

        // Pré-simulação para capturar Custom Error exato caso reverta
        let preSimError: unknown = null;
        try {
          await publicClient.simulateContract({
            address: tokenMeta.address,
            abi: RegulatedTokenAbi,
            functionName: "transfer",
            args: [to, amount],
            account,
          });
        } catch (simErr) {
          preSimError = simErr;
          if (!forceDirect) {
            const decoded = decodeProtocolError(simErr, {
              tokenSymbol: tokenMeta.symbol,
            });
            return NextResponse.json(
              {
                ok: false,
                txHash: null,
                receiptStatus: "error",
                explorerUrl: null,
                decodedError: decoded.translated,
                errorName: decoded.errorName,
                message: decoded.translated.messagePtBr,
              } satisfies SandboxExecuteResponse,
              { status: 200, headers: { "Cache-Control": "no-store" } },
            );
          }
        }

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: tokenMeta.address,
          abi: RegulatedTokenAbi,
          functionName: "transfer",
          args: [to, amount],
          nonce,
          ...(forceDirect ? { gas: 150_000n } : {}),
        });

        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });
        const explorerUrl = getExplorerTxUrl(chainId, txHash);

        if (receipt.status === "reverted") {
          let revertSource: unknown = preSimError;
          if (!revertSource) {
            try {
              await publicClient.call({
                account: account.address,
                to: tokenMeta.address,
                data: encodeFunctionData({
                  abi: RegulatedTokenAbi,
                  functionName: "transfer",
                  args: [to, amount],
                }),
                blockNumber: receipt.blockNumber,
              });
            } catch (replayErr) {
              revertSource = replayErr;
            }
          }
          const decoded = decodeProtocolError(
            revertSource ?? new Error("Transaction reverted on-chain"),
            { tokenSymbol: tokenMeta.symbol },
          );
          return NextResponse.json(
            {
              ok: false,
              txHash,
              receiptStatus: "reverted",
              explorerUrl,
              decodedError: decoded.translated,
              errorName: decoded.errorName,
              message: `Transação minerada e REVERTIDA on-chain (status = 0): ${decoded.translated.titlePtBr}.`,
            } satisfies SandboxExecuteResponse,
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        }

        return NextResponse.json(
          {
            ok: true,
            txHash,
            receiptStatus: "success",
            explorerUrl,
            decodedError: null,
            message: `Transferência de ${tokenMeta.symbol} confirmada on-chain com sucesso.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 2. AUDIT TRANSFER ATTEMPT (Camada 2 — emite TransferAttemptBlocked)
      // =======================================================================
      if (action === "auditTransferAttempt") {
        const tokenMeta = resolveTokenAddress(
          chainId,
          String(body.token ?? "EURt"),
        );
        const from = resolveWalletOrPersonaAddress(chainId, body.from);
        const to = resolveWalletOrPersonaAddress(chainId, body.to);
        const amount = parseAtomicBigInt(body.amount);

        if (!tokenMeta) return jsonError("Token inválido.");
        if (!from || !to) return jsonError("Endereços 'from' e 'to' inválidos.");
        if (amount === null) return jsonError("Valor (amount) inválido.");

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.complianceEngine!,
          abi: ComplianceEngineAbi,
          functionName: "auditTransferAttempt",
          args: [tokenMeta.address, from, to, amount],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message:
              receipt.status === "success"
                ? "Tentativa registrada na trilha auditável on-chain (TransferAttemptBlocked)."
                : "Falha ao registrar tentativa na trilha de auditoria.",
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 3. CREATE OFFER (verifica allowance -> approve se necessário -> createOffer)
      // =======================================================================
      if (action === "createOffer") {
        const baseMeta = resolveTokenAddress(
          chainId,
          String(body.baseToken ?? "EURt"),
        );
        const quoteMeta = resolveTokenAddress(
          chainId,
          String(body.quoteToken ?? "USDt"),
        );
        const baseAmount = parseAtomicBigInt(body.baseAmount);
        const minPrice = parseAtomicBigInt(body.minPrice);
        const durationSeconds = parseAtomicBigInt(body.durationSeconds ?? 86400);

        if (!baseMeta || !quoteMeta) return jsonError("Par de tokens inválido.");
        if (baseAmount === null || baseAmount === 0n) {
          return jsonError("Quantidade do lote (baseAmount) deve ser maior que zero.");
        }
        if (minPrice === null || minPrice === 0n) {
          return jsonError("Preço mínimo (minPrice) deve ser maior que zero.");
        }
        if (
          durationSeconds === null ||
          durationSeconds < MIN_DURATION_SECONDS ||
          durationSeconds > MAX_DURATION_SECONDS
        ) {
          return jsonError(
            "Prazo da oferta deve estar entre 60 segundos (1 min) e 30 dias.",
          );
        }

        const marketAddr = contracts.secondaryMarket!;
        let approvalTxHash: Hash | null = null;

        const currentAllowance = await publicClient.readContract({
          address: baseMeta.address,
          abi: RegulatedTokenAbi,
          functionName: "allowance",
          args: [account.address, marketAddr],
        });

        if (currentAllowance < baseAmount) {
          const approveNonce = await getFreshNonce();
          approvalTxHash = await walletClient.writeContract({
            address: baseMeta.address,
            abi: RegulatedTokenAbi,
            functionName: "approve",
            args: [marketAddr, baseAmount],
            nonce: approveNonce,
          });
          await publicClient.waitForTransactionReceipt({ hash: approvalTxHash });
        }

        const nowTs = await getChainTimestamp();
        const expiresAt = nowTs + durationSeconds;

        await publicClient.simulateContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "createOffer",
          args: [
            baseMeta.address,
            quoteMeta.address,
            baseAmount,
            minPrice,
            expiresAt,
          ],
          account,
        });

        const offerNonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "createOffer",
          args: [
            baseMeta.address,
            quoteMeta.address,
            baseAmount,
            minPrice,
            expiresAt,
          ],
          nonce: offerNonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            approvalTxHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message:
              receipt.status === "success"
                ? `Oferta criada com ativos ${baseMeta.symbol} bloqueados em escrow.`
                : "Criação da oferta revertida on-chain.",
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 4. SUBMIT BID (calcula totalEscrowed -> approve -> submitBid)
      // =======================================================================
      if (action === "submitBid") {
        const offerId = parsePositiveId(body.offerId);
        const grossPrice = parseAtomicBigInt(body.grossPrice);
        const durationSeconds = parseAtomicBigInt(body.durationSeconds ?? 43200);

        if (!offerId) return jsonError("offerId inválido.");
        if (grossPrice === null || grossPrice === 0n) {
          return jsonError("Preço bruto (grossPrice) deve ser maior que zero.");
        }
        if (
          durationSeconds === null ||
          durationSeconds < MIN_DURATION_SECONDS ||
          durationSeconds > MAX_DURATION_SECONDS
        ) {
          return jsonError(
            "Prazo da proposta deve estar entre 60 segundos (1 min) e 30 dias.",
          );
        }

        const marketAddr = contracts.secondaryMarket!;
        const [offer, feeConfig] = await Promise.all([
          publicClient.readContract({
            address: marketAddr,
            abi: SecondaryMarketAbi,
            functionName: "getOffer",
            args: [offerId],
          }),
          publicClient.readContract({
            address: marketAddr,
            abi: SecondaryMarketAbi,
            functionName: "getFeeConfig",
          }),
        ]);

        if (offer.offerId === 0n) {
          return jsonError(`Oferta #${offerId.toString()} não encontrada.`);
        }

        const buyerFeeBps = BigInt(feeConfig[1]);
        const buyerFee = (grossPrice * buyerFeeBps) / 10_000n;
        const totalEscrowed = grossPrice + buyerFee;

        let approvalTxHash: Hash | null = null;
        const currentAllowance = await publicClient.readContract({
          address: offer.quoteToken,
          abi: RegulatedTokenAbi,
          functionName: "allowance",
          args: [account.address, marketAddr],
        });

        if (currentAllowance < totalEscrowed) {
          const approveNonce = await getFreshNonce();
          approvalTxHash = await walletClient.writeContract({
            address: offer.quoteToken,
            abi: RegulatedTokenAbi,
            functionName: "approve",
            args: [marketAddr, totalEscrowed],
            nonce: approveNonce,
          });
          await publicClient.waitForTransactionReceipt({ hash: approvalTxHash });
        }

        const nowTs = await getChainTimestamp();
        const expiresAt = nowTs + durationSeconds;

        await publicClient.simulateContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "submitBid",
          args: [offerId, grossPrice, expiresAt],
          account,
        });

        const bidNonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "submitBid",
          args: [offerId, grossPrice, expiresAt],
          nonce: bidNonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            approvalTxHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message:
              receipt.status === "success"
                ? `Proposta enviada com total em escrow (preço bruto + taxa de comprador) para a oferta #${offerId.toString()}.`
                : "Envio da proposta revertido on-chain.",
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 5. ACCEPT BID (com forceDirect=true + gas: 350_000n para provar revert atômico)
      // =======================================================================
      if (action === "acceptBid") {
        const offerId = parsePositiveId(body.offerId);
        const bidId = parsePositiveId(body.bidId);
        const forceDirect = body.forceDirect === true;

        if (!offerId || !bidId) {
          return jsonError("offerId e bidId válidos são obrigatórios.");
        }

        const marketAddr = contracts.secondaryMarket!;
        let preSimError: unknown = null;
        try {
          await publicClient.simulateContract({
            address: marketAddr,
            abi: SecondaryMarketAbi,
            functionName: "acceptBid",
            args: [offerId, bidId],
            account,
          });
        } catch (simErr) {
          preSimError = simErr;
          if (!forceDirect) {
            const decoded = decodeProtocolError(simErr, { tokenSymbol: "EURt" });
            return NextResponse.json(
              {
                ok: false,
                txHash: null,
                receiptStatus: "error",
                explorerUrl: null,
                decodedError: decoded.translated,
                errorName: decoded.errorName,
                message: decoded.translated.messagePtBr,
              } satisfies SandboxExecuteResponse,
              { status: 200, headers: { "Cache-Control": "no-store" } },
            );
          }
        }

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: "acceptBid",
          args: [offerId, bidId],
          nonce,
          ...(forceDirect ? { gas: 350_000n } : {}),
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });
        const explorerUrl = getExplorerTxUrl(chainId, txHash);

        if (receipt.status === "reverted") {
          let revertSource: unknown = preSimError;
          if (!revertSource) {
            try {
              await publicClient.call({
                account: account.address,
                to: marketAddr,
                data: encodeFunctionData({
                  abi: SecondaryMarketAbi,
                  functionName: "acceptBid",
                  args: [offerId, bidId],
                }),
                blockNumber: receipt.blockNumber,
              });
            } catch (replayErr) {
              revertSource = replayErr;
            }
          }
          const decoded = decodeProtocolError(
            revertSource ?? new Error("acceptBid reverted atomically on-chain"),
            { tokenSymbol: "EURt" },
          );
          return NextResponse.json(
            {
              ok: false,
              txHash,
              receiptStatus: "reverted",
              explorerUrl,
              decodedError: decoded.translated,
              errorName: decoded.errorName,
              message: `Aceite atômico DvP REVERTIDO on-chain (status = 0): ${decoded.translated.titlePtBr}. Nenhum ativo foi trocado.`,
            } satisfies SandboxExecuteResponse,
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        }

        return NextResponse.json(
          {
            ok: true,
            txHash,
            receiptStatus: "success",
            explorerUrl,
            decodedError: null,
            message: `Liquidação atômica DvP concluída para Oferta #${offerId.toString()} / Proposta #${bidId.toString()}.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 6. LIFECYCLE DO MERCADO: cancelOffer, expireOffer, cancelBid, rejectBid, refundBid
      // =======================================================================
      if (
        action === "cancelOffer" ||
        action === "expireOffer" ||
        action === "cancelBid" ||
        action === "rejectBid" ||
        action === "refundBid"
      ) {
        const marketAddr = contracts.secondaryMarket!;
        const targetId =
          action === "cancelOffer" || action === "expireOffer"
            ? parsePositiveId(body.offerId)
            : parsePositiveId(body.bidId);

        if (!targetId) {
          return jsonError("Identificador numérico (offerId/bidId) inválido.");
        }

        await publicClient.simulateContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: action,
          args: [targetId],
          account,
        });

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: marketAddr,
          abi: SecondaryMarketAbi,
          functionName: action,
          args: [targetId],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        const actionLabels: Record<string, string> = {
          cancelOffer: `Oferta #${targetId.toString()} cancelada e saldo devolvido do escrow.`,
          expireOffer: `Oferta #${targetId.toString()} marcada como expirada e saldo devolvido.`,
          cancelBid: `Proposta #${targetId.toString()} cancelada e escrow estornado ao comprador.`,
          rejectBid: `Proposta #${targetId.toString()} rejeitada pelo vendedor.`,
          refundBid: `Escrow da proposta #${targetId.toString()} reembolsado integralmente.`,
        };

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message: actionLabels[action] ?? "Ação concluída no mercado secundário.",
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 7. AÇÕES ADMINISTRATIVAS DE DEMO (COMPLIANCE_ROLE / GOVERNANCE_ROLE)
      // =======================================================================
      if (action === "revokeIdentity") {
        const wallet = resolveDemoWalletOnly(chainId, body.wallet);
        if (!wallet) {
          return jsonError(
            "Carteira alvo inválida. No Modo Sandbox, ações administrativas são restritas às carteiras sintéticas W1..W9.",
          );
        }
        const reason = validatedRevokeReason ?? "SANDBOX_DEMO_REVOCATION";

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.identityRegistry!,
          abi: IdentityRegistryAbi,
          functionName: "revokeIdentity",
          args: [wallet, reason],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message: "Carteira revogada imediatamente no IdentityRegistry.",
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "approveIdentity" || action === "upsertIdentity") {
        const wallet =
          action === "upsertIdentity"
            ? resolveWalletOrPersonaAddress(chainId, body.wallet)
            : resolveDemoWalletOnly(chainId, body.wallet);
        if (!wallet) {
          return jsonError(
            action === "upsertIdentity"
              ? "Endereço EVM da carteira alvo inválido."
              : "Carteira alvo inválida. No Modo Sandbox, use um endereço válido ou W1..W9.",
          );
        }

        const jurisdiction = Number(body.jurisdiction ?? 76);
        if (!Number.isInteger(jurisdiction) || jurisdiction <= 0 || jurisdiction > 999) {
          return jsonError("Código de jurisdição ISO inválido (1..999).");
        }

        const lockupSeconds = parseAtomicBigInt(body.lockupSeconds ?? 0);
        if (lockupSeconds === null || lockupSeconds > MAX_LOCKUP_SECONDS) {
          return jsonError(
            "Duração de carência inválida (permitido entre 0 e 30 dias).",
          );
        }

        const kycDays = parseAtomicBigInt(body.kycDays ?? 365);
        if (
          kycDays === null ||
          kycDays < MIN_KYC_DAYS ||
          kycDays > MAX_KYC_DAYS
        ) {
          return jsonError(
            "Validade de KYC inválida (permitido entre 1 e 730 dias).",
          );
        }

        const nowTs = await getChainTimestamp();
        const lockupUntil = lockupSeconds > 0n ? nowTs + lockupSeconds : 0n;
        const kycExpiresAt = nowTs + kycDays * 86_400n;

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.identityRegistry!,
          abi: IdentityRegistryAbi,
          functionName: "setIdentity",
          args: [wallet, jurisdiction, lockupUntil, kycExpiresAt],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            signerRole: signerRoleLabel,
            message: `Carteira ${wallet.slice(0, 8)}… aprovada/atualizada via COMPLIANCE_ROLE (ISO ${jurisdiction}, KYC +${kycDays.toString()}d).`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "renewKyc") {
        const wallet = resolveDemoWalletOnly(chainId, body.wallet);
        if (!wallet) {
          return jsonError(
            "Carteira alvo inválida. No Modo Sandbox, ações administrativas são restritas às carteiras sintéticas W1..W9.",
          );
        }

        const kycDays = parseAtomicBigInt(body.kycDays ?? 365);
        if (
          kycDays === null ||
          kycDays < MIN_KYC_DAYS ||
          kycDays > MAX_KYC_DAYS
        ) {
          return jsonError(
            "Validade de KYC inválida (permitido entre 1 e 730 dias).",
          );
        }

        const nowTs = await getChainTimestamp();
        const newKycExpiresAt = nowTs + kycDays * 86_400n;

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.identityRegistry!,
          abi: IdentityRegistryAbi,
          functionName: "renewKyc",
          args: [wallet, newKycExpiresAt],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message: `KYC renovado por +${kycDays.toString()} dias com sucesso.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "setLockup") {
        const wallet = resolveDemoWalletOnly(chainId, body.wallet);
        if (!wallet) {
          return jsonError(
            "Carteira alvo inválida. No Modo Sandbox, ações administrativas são restritas às carteiras sintéticas W1..W9.",
          );
        }

        const lockupSeconds = parseAtomicBigInt(body.lockupSeconds ?? 0);
        if (lockupSeconds === null || lockupSeconds > MAX_LOCKUP_SECONDS) {
          return jsonError(
            "Duração de carência inválida (permitido entre 0 e 30 dias).",
          );
        }

        const nowTs = await getChainTimestamp();
        const newLockupUntil = lockupSeconds > 0n ? nowTs + lockupSeconds : 0n;

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.identityRegistry!,
          abi: IdentityRegistryAbi,
          functionName: "setLockup",
          args: [wallet, newLockupUntil],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message:
              lockupSeconds > 0n
                ? "Período de carência aplicado na carteira."
                : "Carência zerada (liberada) na carteira.",
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "setJurisdictionAllowed") {
        const jurisdiction = Number(body.jurisdiction);
        const allowed = Boolean(body.allowed);
        if (!Number.isInteger(jurisdiction) || jurisdiction <= 0 || jurisdiction > 65535) {
          return jsonError("Código de jurisdição ISO inválido (1..65535).");
        }
        if (PROTECTED_BASE_JURISDICTIONS.has(jurisdiction) && !allowed) {
          return jsonError(
            "Não é permitido bloquear jurisdições-base de demonstração (ISO 76, 620 ou 276) no Modo Sandbox.",
          );
        }

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.identityRegistry!,
          abi: IdentityRegistryAbi,
          functionName: "setJurisdictionAllowed",
          args: [jurisdiction, allowed],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message: `Jurisdição ISO ${jurisdiction} ${allowed ? "habilitada" : "bloqueada"} na política global.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "togglePause") {
        const tokenMeta = resolveTokenAddress(
          chainId,
          String(body.token ?? "EURt"),
        );
        if (!tokenMeta) return jsonError("Token inválido (use EURt, USDt ou GBPt).");

        const currentlyPaused = await publicClient.readContract({
          address: tokenMeta.address,
          abi: RegulatedTokenAbi,
          functionName: "paused",
        });

        const shouldPause =
          typeof body.paused === "boolean" ? body.paused : !currentlyPaused;

        if (currentlyPaused === shouldPause) {
          return NextResponse.json(
            {
              ok: true,
              txHash: null,
              receiptStatus: "success",
              explorerUrl: null,
              decodedError: null,
              signerRole: signerRoleLabel,
              message: shouldPause
                ? `O ativo ${tokenMeta.symbol} já se encontra pausado on-chain.`
                : `O ativo ${tokenMeta.symbol} já está ativo (despausado) on-chain.`,
            } satisfies SandboxExecuteResponse,
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        }

        // Pausa emergencial é imediata via PAUSER_ROLE (sem timelock)
        if (shouldPause) {
          await publicClient.simulateContract({
            address: tokenMeta.address,
            abi: RegulatedTokenAbi,
            functionName: "pause",
            account,
          });

          const nonce = await getFreshNonce();
          const txHash = await walletClient.writeContract({
            address: tokenMeta.address,
            abi: RegulatedTokenAbi,
            functionName: "pause",
            nonce,
          });
          const receipt = await publicClient.waitForTransactionReceipt({
            hash: txHash,
          });

          return NextResponse.json(
            {
              ok: receipt.status === "success",
              txHash,
              receiptStatus: receipt.status,
              explorerUrl: getExplorerTxUrl(chainId, txHash),
              decodedError: null,
              signerRole: "PAUSER_ROLE (Emergencial)",
              message: `Ativo ${tokenMeta.symbol} pausado imediatamente via PAUSER_ROLE (sem atraso de Timelock).`,
            } satisfies SandboxExecuteResponse,
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        }

        // Retomada (unpause) exige GOVERNANCE_ROLE -> ProtocolTimelock (schedule -> wait -> execute)
        if (!contracts.protocolTimelock) {
          return jsonError(
            "ProtocolTimelock não configurado para agendar despausa nesta rede.",
            400,
          );
        }

        const unpauseData = encodeFunctionData({
          abi: RegulatedTokenAbi,
          functionName: "unpause",
        });
        const minDelay = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getMinDelay",
        });
        const salt = keccak256(
          stringToHex(`VAULT_UNPAUSE_${tokenMeta.symbol}_${Date.now()}_${Math.random()}`),
        );
        const operationId = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "hashOperation",
          args: [tokenMeta.address, 0n, unpauseData, zeroHash, salt],
        });

        await publicClient.simulateContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "schedule",
          args: [tokenMeta.address, 0n, unpauseData, zeroHash, salt, minDelay],
          account,
        });

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "schedule",
          args: [tokenMeta.address, 0n, unpauseData, zeroHash, salt, minDelay],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });
        const readyTimestamp = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getTimestamp",
          args: [operationId],
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            signerRole: "GOVERNANCE (Proposer Timelock)",
            governanceOp: {
              operationId,
              target: tokenMeta.address,
              data: unpauseData,
              salt,
              minDelay: Number(minDelay),
              readyAt: Number(readyTimestamp),
              summary: `Despausar ${tokenMeta.symbol} (unpause via Timelock)`,
              token: tokenMeta.symbol,
              scheduleTxHash: txHash,
            },
            message: `Despausa de ${tokenMeta.symbol} agendada no ProtocolTimelock (delay ${minDelay.toString()}s). Clique em "Executar no Timelock" ao fim da contagem.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 7B. GOVERNANÇA VIA PROTOCOL TIMELOCK (scheduleGovernanceOp / executeGovernanceOp)
      // =======================================================================
      if (action === "scheduleGovernanceOp") {
        if (!contracts.protocolTimelock) {
          return jsonError(
            "O contrato ProtocolTimelock não está implantado nesta rede.",
            400,
          );
        }

        const opType = typeof body.opType === "string" ? body.opType.trim() : "";
        let target: Address | null = null;
        let data: Hex | null = null;
        let summary = "";
        let tokenTag: RegulatedTokenSymbol | undefined;

        if (opType === "setMaxConcentrationBps") {
          const bps = Number(body.bps);
          if (!Number.isInteger(bps) || bps < 500 || bps > 5000) {
            return jsonError(
              "No Modo Sandbox, o teto de concentração deve ficar entre 5% (500 bps) e 50% (5.000 bps).",
            );
          }
          const reason = sanitizeTechnicalReason(
            body.reason,
            `SANDBOX_CONCENTRATION_${bps}_BPS`,
          );
          target = contracts.complianceEngine!;
          data = encodeFunctionData({
            abi: ComplianceEngineAbi,
            functionName: "setMaxConcentrationBps",
            args: [bps, reason],
          });
          summary = `Teto de concentração → ${(bps / 100).toFixed(2)}% (${bps} bps)`;
        } else if (opType === "setEnforceConcentrationOnMint") {
          const enforced = Boolean(body.enforced);
          target = contracts.complianceEngine!;
          data = encodeFunctionData({
            abi: ComplianceEngineAbi,
            functionName: "setEnforceConcentrationOnMint",
            args: [enforced],
          });
          summary = `Concentração na emissão (mint) → ${enforced ? "Ativada" : "Desativada"}`;
        } else if (opType === "setFeeConfig") {
          const sellerFeeBps = Number(body.sellerFeeBps);
          const buyerFeeBps = Number(body.buyerFeeBps);
          const primaryFeeBps = Number(body.primaryFeeBps);
          if (
            !Number.isInteger(sellerFeeBps) ||
            !Number.isInteger(buyerFeeBps) ||
            !Number.isInteger(primaryFeeBps) ||
            sellerFeeBps < 0 ||
            sellerFeeBps > 300 ||
            buyerFeeBps < 0 ||
            buyerFeeBps > 300 ||
            primaryFeeBps < 0 ||
            primaryFeeBps > 500
          ) {
            return jsonError(
              "Taxas fora dos limites seguros do Sandbox (vendedor/comprador 0..300 bps; primária 0..500 bps).",
            );
          }
          if (sellerFeeBps + buyerFeeBps > primaryFeeBps) {
            return jsonError(
              "A soma das taxas secundárias (vendedor + comprador) não pode superar a taxa primária.",
            );
          }
          const currentFeeConfig = await publicClient.readContract({
            address: contracts.secondaryMarket!,
            abi: SecondaryMarketAbi,
            functionName: "getFeeConfig",
          });
          const fixedCollector = currentFeeConfig[3];
          target = contracts.secondaryMarket!;
          data = encodeFunctionData({
            abi: SecondaryMarketAbi,
            functionName: "setFeeConfig",
            args: [sellerFeeBps, buyerFeeBps, primaryFeeBps, fixedCollector],
          });
          summary = `Taxas do Mercado → Vend ${(sellerFeeBps / 100).toFixed(2)}% / Comp ${(buyerFeeBps / 100).toFixed(2)}% / Prim ${(primaryFeeBps / 100).toFixed(2)}%`;
        } else if (opType === "setPairAllowed") {
          const baseMeta = resolveTokenAddress(chainId, String(body.baseToken ?? "EURt"));
          const quoteMeta = resolveTokenAddress(chainId, String(body.quoteToken ?? "USDt"));
          const allowed = Boolean(body.allowed);
          if (!baseMeta || !quoteMeta) {
            return jsonError("Par de tokens inválido (use EURt, USDt ou GBPt).");
          }
          if (baseMeta.address.toLowerCase() === quoteMeta.address.toLowerCase()) {
            return jsonError("Os tokens base e cotação devem ser diferentes.");
          }
          target = contracts.secondaryMarket!;
          data = encodeFunctionData({
            abi: SecondaryMarketAbi,
            functionName: "setPairAllowed",
            args: [baseMeta.address, quoteMeta.address, allowed],
          });
          summary = `Par ${baseMeta.symbol}/${quoteMeta.symbol} → ${allowed ? "Habilitado" : "Bloqueado"}`;
        } else if (opType === "setAutoPauseEnabled") {
          if (!contracts.reserveAttestation) {
            return jsonError("ReserveAttestation não implantado nesta rede.", 400);
          }
          const tokenMeta = resolveTokenAddress(chainId, String(body.token ?? "EURt"));
          if (!tokenMeta) {
            return jsonError("Token inválido (use EURt, USDt ou GBPt).");
          }
          const enabled = Boolean(body.enabled);
          const reason = sanitizeTechnicalReason(
            body.reason,
            `SANDBOX_AUTOPAUSE_${tokenMeta.symbol.toUpperCase()}_${enabled ? "ON" : "OFF"}`,
          );
          target = contracts.reserveAttestation;
          data = encodeFunctionData({
            abi: ReserveAttestationAbi,
            functionName: "setAutoPauseEnabled",
            args: [tokenMeta.address, enabled, reason],
          });
          tokenTag = tokenMeta.symbol;
          summary = `Auto-pausa de lastro (${tokenMeta.symbol}) → ${enabled ? "Ativada" : "Desativada"}`;
        } else if (opType === "unpause") {
          const tokenMeta = resolveTokenAddress(chainId, String(body.token ?? "EURt"));
          if (!tokenMeta) {
            return jsonError("Token inválido (use EURt, USDt ou GBPt).");
          }
          target = tokenMeta.address;
          data = encodeFunctionData({
            abi: RegulatedTokenAbi,
            functionName: "unpause",
          });
          tokenTag = tokenMeta.symbol;
          summary = `Retomar negociação de ${tokenMeta.symbol} (unpause)`;
        } else {
          return jsonError(
            `Operação de governança '${opType || "vazia"}' não permitida na whitelist do Timelock.`,
          );
        }

        const minDelay = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getMinDelay",
        });

        const salt = keccak256(
          stringToHex(`VAULT_GOV_${opType}_${Date.now()}_${Math.random()}`),
        );
        const operationId = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "hashOperation",
          args: [target, 0n, data, zeroHash, salt],
        });

        await publicClient.simulateContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "schedule",
          args: [target, 0n, data, zeroHash, salt, minDelay],
          account,
        });

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "schedule",
          args: [target, 0n, data, zeroHash, salt, minDelay],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });
        const readyTimestamp = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getTimestamp",
          args: [operationId],
        });

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            signerRole: "GOVERNANCE (Proposer Timelock)",
            governanceOp: {
              operationId,
              target,
              data,
              salt,
              minDelay: Number(minDelay),
              readyAt: Number(readyTimestamp),
              summary,
              token: tokenTag,
              scheduleTxHash: txHash,
            },
            message: `Proposta agendada no ProtocolTimelock (${summary}). Aguarde ${minDelay.toString()}s para executar.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "executeGovernanceOp") {
        if (!contracts.protocolTimelock) {
          return jsonError(
            "O contrato ProtocolTimelock não está implantado nesta rede.",
            400,
          );
        }

        const rawTarget = typeof body.target === "string" ? body.target.trim() : "";
        const rawData = typeof body.data === "string" ? body.data.trim() : "";
        const rawSalt = typeof body.salt === "string" ? body.salt.trim() : "";

        if (!isAddress(rawTarget)) {
          return jsonError("Endereço alvo (target) inválido para execução no Timelock.");
        }
        if (!isHex(rawData) || rawData.length < 10) {
          return jsonError("Payload calldata (data) inválido.");
        }
        if (!isHex(rawSalt) || rawSalt.length !== 66) {
          return jsonError("Salt (bytes32) inválido.");
        }

        const allowedTargets = new Set(
          [
            contracts.complianceEngine,
            contracts.secondaryMarket,
            contracts.reserveAttestation,
            contracts.eurt,
            contracts.usdt,
            contracts.gbpt,
          ]
            .filter((addr): addr is Address => Boolean(addr))
            .map((addr) => addr.toLowerCase()),
        );
        if (!allowedTargets.has(rawTarget.toLowerCase())) {
          return jsonError(
            "O contrato alvo não pertence à lista oficial de contratos governados pelo ProtocolTimelock.",
            403,
          );
        }

        const target = rawTarget as Address;
        const data = rawData as Hex;
        const salt = rawSalt as Hash;

        const operationId = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "hashOperation",
          args: [target, 0n, data, zeroHash, salt],
        });

        const [isDone, isReady, readyTs, latestBlock] = await Promise.all([
          publicClient.readContract({
            address: contracts.protocolTimelock,
            abi: ProtocolTimelockAbi,
            functionName: "isOperationDone",
            args: [operationId],
          }),
          publicClient.readContract({
            address: contracts.protocolTimelock,
            abi: ProtocolTimelockAbi,
            functionName: "isOperationReady",
            args: [operationId],
          }),
          publicClient.readContract({
            address: contracts.protocolTimelock,
            abi: ProtocolTimelockAbi,
            functionName: "getTimestamp",
            args: [operationId],
          }),
          publicClient.getBlock({ blockTag: "latest" }),
        ]);

        if (isDone) {
          return NextResponse.json(
            {
              ok: true,
              txHash: null,
              receiptStatus: "success",
              explorerUrl: null,
              decodedError: null,
              signerRole: "GOVERNANCE (Executor Timelock)",
              message: "Esta operação do ProtocolTimelock já foi executada anteriormente.",
            } satisfies SandboxExecuteResponse,
            { status: 200, headers: { "Cache-Control": "no-store" } },
          );
        }

        if (!isReady) {
          const remaining =
            readyTs > latestBlock.timestamp
              ? Number(readyTs - latestBlock.timestamp)
              : 1;
          return jsonError(
            readyTs === 0n
              ? "Operação não encontrada ou ainda não agendada no ProtocolTimelock."
              : `Atraso de segurança do ProtocolTimelock ainda em curso. Aguarde mais ${remaining}s e tente executar novamente.`,
            200,
          );
        }

        await publicClient.simulateContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "execute",
          args: [target, 0n, data, zeroHash, salt],
          account,
        });

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "execute",
          args: [target, 0n, data, zeroHash, salt],
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        const summaryLabel =
          typeof body.summary === "string" && body.summary.trim().length > 0
            ? body.summary.trim()
            : "Alteração estrutural";

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            signerRole: "GOVERNANCE (Executor Timelock)",
            message: `Operação executada no ProtocolTimelock com sucesso: ${summaryLabel}.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      // =======================================================================
      // 8. PROVA DE LASTRO (FASE 8): publishAttestation (ADMIN) & checkAndEnforceReserve
      // =======================================================================
      if (action === "publishAttestation") {
        if (!contracts.reserveAttestation) {
          return jsonError(
            "O módulo ReserveAttestation ainda não está implantado nesta rede.",
            400,
          );
        }

        const tokenMeta = resolveTokenAddress(
          chainId,
          String(body.token ?? "EURt"),
        );
        if (!tokenMeta) {
          return jsonError("Token inválido (use EURt, USDt ou GBPt).");
        }

        const preset =
          typeof body.preset === "string" ? body.preset.trim().toUpperCase() : "";
        if (!RESERVE_ATTESTATION_PRESETS.has(preset)) {
          return jsonError(
            "Preset de atestação inválido. Utilize HEALTHY_100, HEALTHY_120 ou DEFICIT_95.",
            400,
          );
        }

        // Deriva lastro e reportHash estritamente no servidor (Zero PII / Anti-Abuso)
        const [totalSupply, latestBlock, wasPausedBefore] = await Promise.all([
          publicClient.readContract({
            address: tokenMeta.address,
            abi: RegulatedTokenAbi,
            functionName: "totalSupply",
          }),
          publicClient.getBlock({ blockTag: "latest" }),
          publicClient.readContract({
            address: tokenMeta.address,
            abi: RegulatedTokenAbi,
            functionName: "paused",
          }),
        ]);

        if (totalSupply === 0n) {
          return jsonError(
            "Token ainda sem oferta circulante para simulação de lastro.",
            400,
          );
        }

        const wallTs = BigInt(Math.floor(Date.now() / 1000));
        const nowTs = latestBlock.timestamp > wallTs ? latestBlock.timestamp : wallTs;
        const validUntil = nowTs + RESERVE_VALIDITY_SECONDS;

        let attestedReserve: bigint;
        let presetTag: string;
        if (preset === "HEALTHY_120") {
          attestedReserve = (totalSupply * 120n) / 100n;
          presetTag = "120";
        } else if (preset === "DEFICIT_95") {
          attestedReserve = (totalSupply * 95n) / 100n;
          presetTag = "95";
        } else {
          attestedReserve = totalSupply;
          presetTag = "100";
        }

        const reportHash = keccak256(
          stringToHex(
            `SANDBOX_ATTEST_${presetTag}_${tokenMeta.symbol.toUpperCase()}_${latestBlock.number.toString()}`,
          ),
        );

        const { request } = await publicClient.simulateContract({
          address: contracts.reserveAttestation,
          abi: ReserveAttestationAbi,
          functionName: "publishAttestation",
          args: [tokenMeta.address, attestedReserve, validUntil, reportHash],
          account,
        });

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          ...request,
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        let responseMessage: string;
        if (preset === "DEFICIT_95") {
          let isPausedAfter = false;
          try {
            isPausedAfter = await publicClient.readContract({
              address: tokenMeta.address,
              abi: RegulatedTokenAbi,
              functionName: "paused",
              blockNumber: receipt.blockNumber,
            });
          } catch {
            isPausedAfter = await publicClient.readContract({
              address: tokenMeta.address,
              abi: RegulatedTokenAbi,
              functionName: "paused",
            });
          }
          if (!wasPausedBefore && isPausedAfter) {
            responseMessage = `Atestação de déficit (95%) publicada para ${tokenMeta.symbol}. A pausa automática foi acionada on-chain.`;
          } else if (wasPausedBefore && isPausedAfter) {
            responseMessage = `Atestação de déficit (95%) publicada para ${tokenMeta.symbol}. O token já estava pausado on-chain.`;
          } else {
            responseMessage = `Atestação de déficit (95%) publicada para ${tokenMeta.symbol}. A política de auto-pausa está desabilitada; novos mints permanecem bloqueados.`;
          }
        } else if (preset === "HEALTHY_120") {
          responseMessage = `Lastro de ${tokenMeta.symbol} reatestado com folga de 120% (validade +30 dias). Se o ativo estiver pausado, requer despausa manual da governança.`;
        } else {
          responseMessage = `Lastro de ${tokenMeta.symbol} reatestado em 100% (validade +30 dias). Se o ativo estiver pausado, requer despausa manual da governança.`;
        }

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message: responseMessage,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      if (action === "checkAndEnforceReserve") {
        if (!contracts.reserveAttestation) {
          return jsonError(
            "O módulo ReserveAttestation ainda não está implantado nesta rede.",
            400,
          );
        }

        const tokenMeta = resolveTokenAddress(
          chainId,
          String(body.token ?? "EURt"),
        );
        if (!tokenMeta) {
          return jsonError("Token inválido (use EURt, USDt ou GBPt).");
        }

        const sim = await publicClient.simulateContract({
          address: contracts.reserveAttestation,
          abi: ReserveAttestationAbi,
          functionName: "checkAndEnforceReserve",
          args: [tokenMeta.address],
          account,
        });
        const willAutoPause = Boolean(sim.result);

        const nonce = await getFreshNonce();
        const txHash = await walletClient.writeContract({
          ...sim.request,
          nonce,
        });
        const receipt = await publicClient.waitForTransactionReceipt({
          hash: txHash,
        });

        const actorNote = watchdogRelayedByAdmin
          ? `${effectivePersona} (relayer financiado no lugar de ${requestedPersona})`
          : effectivePersona;

        return NextResponse.json(
          {
            ok: receipt.status === "success",
            txHash,
            receiptStatus: receipt.status,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: null,
            message: willAutoPause
              ? `Watchdog (${actorNote}) detectou violação de lastro/validade e pausou ${tokenMeta.symbol} automaticamente.`
              : `Watchdog (${actorNote}) executado com sucesso: ${tokenMeta.symbol} já estava saudável ou pausado (operação idempotente).`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      return jsonError("Ação não reconhecida.", 400);
    } catch (err) {
      const decoded = decodeProtocolError(err, {
        tokenSymbol: tokenSymbolContext,
      });

      const lowerMsg = decoded.rawMessage.toLowerCase();
      if (lowerMsg.includes("insufficient funds")) {
        return NextResponse.json(
          {
            ok: false,
            txHash: null,
            receiptStatus: "error",
            explorerUrl: null,
            decodedError: null,
            message: `A carteira Sandbox ${effectivePersona} não possui saldo suficiente de ETH de testnet para pagar o gás da transação.`,
          } satisfies SandboxExecuteResponse,
          { status: 200, headers: { "Cache-Control": "no-store" } },
        );
      }

      const fallbackMessage =
        decoded.errorName !== null
          ? decoded.translated.messagePtBr
          : decoded.rawMessage && decoded.rawMessage.length > 0
            ? `Erro ao executar na rede: ${decoded.rawMessage.slice(0, 220)}`
            : decoded.translated.messagePtBr;

      return NextResponse.json(
        {
          ok: false,
          txHash: null,
          receiptStatus: "error",
          explorerUrl: null,
          decodedError: decoded.errorName ? decoded.translated : null,
          errorName: decoded.errorName,
          message: fallbackMessage,
        } satisfies SandboxExecuteResponse,
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
  });
}
