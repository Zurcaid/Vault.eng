import fs from "node:fs";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import {
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  keccak256,
  stringToHex,
  type Account,
  type Address,
  type Chain,
  type Hash,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { anvil, baseSepolia, sepolia } from "viem/chains";
import { RegulatedTokenAbi, ReserveAttestationAbi } from "@/abi";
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
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import type { RegulatedTokenSymbol } from "@/lib/protocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const ATTESTER_DERIVATION_INDEX = 13;
const RESERVE_VALIDITY_SECONDS = 30n * 86_400n;
const ANVIL_DEFAULT_MNEMONIC =
  "test test test test test test test test test test test junk";

const ALLOWED_CHAIN_MAP: Readonly<Record<number, Chain>> = {
  [ANVIL_CHAIN_ID]: anvil,
  [BASE_SEPOLIA_CHAIN_ID]: baseSepolia,
  [ETH_SEPOLIA_CHAIN_ID]: sepolia,
};

interface MockCustodianAsset {
  currency: string;
  accountRef: string;
  reserveAmountAtomic: string;
  decimals: number;
  coverageTargetBps: number;
  notes?: string;
}

interface MockCustodianSnapshot {
  schemaVersion: string;
  custodianId: string;
  custodianName: string;
  updatedAt: string;
  snapshotId: string;
  assets: Record<RegulatedTokenSymbol, MockCustodianAsset>;
}

const DEFAULT_CUSTODIAN_SNAPSHOT: MockCustodianSnapshot = {
  schemaVersion: "1.0.0",
  custodianId: "VAULT-CUSTODY-SIM-EU-01",
  custodianName: "Vault Institutional Custody (Simulated Reserve Feed)",
  updatedAt: "2026-12-03T14:00:00Z",
  snapshotId: "SNAP-20261203-001",
  assets: {
    EURt: {
      currency: "EUR",
      accountRef: "CUST-EUR-SEG-001",
      reserveAmountAtomic: "10000000000",
      decimals: 6,
      coverageTargetBps: 10000,
    },
    USDt: {
      currency: "USD",
      accountRef: "CUST-USD-SEG-002",
      reserveAmountAtomic: "10000000000",
      decimals: 6,
      coverageTargetBps: 10000,
    },
    GBPt: {
      currency: "GBP",
      accountRef: "CUST-GBP-SEG-003",
      reserveAmountAtomic: "10000000000",
      decimals: 6,
      coverageTargetBps: 10000,
    },
  },
};

// Overrides em memória compatíveis com runtime read-only da Vercel (sem escrita em disco)
const memoryOverrides = new Map<
  string,
  { reserveAtomic: bigint; snapshotId: string; updatedAt: string }
>();

function stripQuotes(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/^["']|["']$/g, "");
}

function loadBaseCustodianSnapshot(): MockCustodianSnapshot {
  const candidates = [
    path.resolve(process.cwd(), "scripts", "custodian", "mock-custodian.json"),
    path.resolve(process.cwd(), "..", "scripts", "custodian", "mock-custodian.json"),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return JSON.parse(fs.readFileSync(candidate, "utf8")) as MockCustodianSnapshot;
      }
    } catch {
      // fallback para snapshot padrão embutido
    }
  }
  return DEFAULT_CUSTODIAN_SNAPSHOT;
}

function getServerTransport(chainId: SupportedChainId) {
  const urls: string[] = [];
  if (chainId === BASE_SEPOLIA_CHAIN_ID) {
    const primary =
      stripQuotes(process.env.BASE_SEPOLIA_RPC_URL) ||
      stripQuotes(process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL);
    if (primary) urls.push(primary);
  } else if (chainId === ETH_SEPOLIA_CHAIN_ID) {
    const primary =
      stripQuotes(process.env.ETH_SEPOLIA_RPC_URL) ||
      stripQuotes(process.env.NEXT_PUBLIC_ETH_SEPOLIA_RPC_URL);
    if (primary) urls.push(primary);
  } else {
    urls.push(stripQuotes(process.env.ANVIL_RPC_URL) || DEFAULT_RPC_URLS[ANVIL_CHAIN_ID]);
  }
  for (const u of FALLBACK_RPC_URLS[chainId]) {
    if (!urls.includes(u)) urls.push(u);
  }
  if (urls.length <= 1) return http(urls[0], { timeout: 20_000 });
  return fallback(
    urls.map((u) => http(u, { timeout: 20_000 })),
    { rank: false, retryCount: 2 },
  );
}

function resolveAttesterAccount(chainId: SupportedChainId): Account {
  const envPk = stripQuotes(process.env.ATTESTER_PRIVATE_KEY);
  if (envPk) {
    const normalized =
      envPk.startsWith("0x") || envPk.startsWith("0X")
        ? (`0x${envPk.slice(2)}` as `0x${string}`)
        : (`0x${envPk}` as `0x${string}`);
    return privateKeyToAccount(normalized);
  }
  const envMnemonic = stripQuotes(process.env.DEMO_MNEMONIC);
  if (envMnemonic) {
    return mnemonicToAccount(envMnemonic, { addressIndex: ATTESTER_DERIVATION_INDEX });
  }
  if (chainId === ANVIL_CHAIN_ID) {
    return mnemonicToAccount(ANVIL_DEFAULT_MNEMONIC, {
      addressIndex: ATTESTER_DERIVATION_INDEX,
    });
  }
  throw new Error("Conta ATTESTER_ROLE não configurada no servidor (DEMO_MNEMONIC ausente).");
}

function parseChainId(raw: unknown): SupportedChainId | null {
  const id = Number(raw ?? BASE_SEPOLIA_CHAIN_ID);
  if (id === ANVIL_CHAIN_ID && !isAnvilEnabled()) return null;
  if (!(id in ALLOWED_CHAIN_MAP)) return null;
  return id as SupportedChainId;
}

function getEffectiveCustodianReserve(
  chainId: SupportedChainId,
  symbol: RegulatedTokenSymbol,
  base: MockCustodianSnapshot,
): { reserveAtomic: bigint; snapshotId: string; updatedAt: string; accountRef: string } {
  const key = `${chainId}:${symbol}`;
  const override = memoryOverrides.get(key);
  const entry = base.assets[symbol];
  return {
    reserveAtomic: override ? override.reserveAtomic : BigInt(entry.reserveAmountAtomic),
    snapshotId: override ? override.snapshotId : base.snapshotId,
    updatedAt: override ? override.updatedAt : base.updatedAt,
    accountRef: entry.accountRef,
  };
}

async function buildCustodianStatus(chainId: SupportedChainId) {
  const base = loadBaseCustodianSnapshot();
  const contracts = getContractsForChain(chainId);
  const chain = ALLOWED_CHAIN_MAP[chainId];

  if (!isCoreProtocolDeployed(chainId) || !contracts.reserveAttestation) {
    return {
      ok: false,
      chainId,
      custodianId: base.custodianId,
      custodianName: base.custodianName,
      snapshotId: base.snapshotId,
      updatedAt: base.updatedAt,
      assets: [],
      message: "Protocolo ou módulo ReserveAttestation ainda não implantado nesta rede.",
    };
  }

  const publicClient = createPublicClient({
    chain,
    transport: getServerTransport(chainId),
  });
  const reserveAddr = contracts.reserveAttestation;
  const latestBlock = await publicClient.getBlock({ blockTag: "latest" });

  const tokens: { symbol: RegulatedTokenSymbol; address: Address | null }[] = [
    { symbol: "EURt", address: contracts.eurt },
    { symbol: "USDt", address: contracts.usdt },
    { symbol: "GBPt", address: contracts.gbpt },
  ];

  const assets = [];
  for (const t of tokens) {
    if (!t.address) continue;
    const cust = getEffectiveCustodianReserve(chainId, t.symbol, base);
    const [totalSupply, paused, health, report, autoPauseEnabled] = await Promise.all([
      publicClient.readContract({
        address: t.address,
        abi: RegulatedTokenAbi,
        functionName: "totalSupply",
      }),
      publicClient.readContract({
        address: t.address,
        abi: RegulatedTokenAbi,
        functionName: "paused",
      }),
      publicClient.readContract({
        address: reserveAddr,
        abi: ReserveAttestationAbi,
        functionName: "getReserveHealth",
        args: [t.address],
      }),
      publicClient.readContract({
        address: reserveAddr,
        abi: ReserveAttestationAbi,
        functionName: "getLatestAttestation",
        args: [t.address],
      }),
      publicClient.readContract({
        address: reserveAddr,
        abi: ReserveAttestationAbi,
        functionName: "autoPauseEnabled",
        args: [t.address],
      }),
    ]);

    const coverageBps =
      totalSupply > 0n ? Number((cust.reserveAtomic * 10_000n) / totalSupply) : 10_000;
    const divergent = cust.reserveAtomic !== report.attestedReserve;
    const deficit = cust.reserveAtomic < totalSupply;

    assets.push({
      symbol: t.symbol,
      tokenAddress: t.address,
      accountRef: cust.accountRef,
      snapshotId: cust.snapshotId,
      updatedAt: cust.updatedAt,
      custodianReserveAtomic: cust.reserveAtomic.toString(),
      onChainSupplyAtomic: totalSupply.toString(),
      attestedReserveAtomic: report.attestedReserve.toString(),
      coverageBps,
      divergent,
      deficit,
      healthy: health[0],
      reasonCode: Number(health[1]),
      validUntil: report.validUntil.toString(),
      paused,
      autoPauseEnabled,
      reportHash: report.reportHash,
    });
  }

  return {
    ok: true,
    chainId,
    blockNumber: latestBlock.number.toString(),
    custodianId: base.custodianId,
    custodianName: base.custodianName,
    snapshotId: base.snapshotId,
    updatedAt: base.updatedAt,
    assets,
  };
}

export async function GET(req: NextRequest) {
  const chainId = parseChainId(req.nextUrl.searchParams.get("chainId"));
  if (!chainId) {
    return NextResponse.json(
      { ok: false, message: "Chain ID inválido ou desabilitado." },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  try {
    const status = await buildCustodianStatus(chainId);
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        message: err instanceof Error ? err.message : "Falha ao consultar custodiante.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json(
        { ok: false, message: "Corpo JSON inválido." },
        { status: 400 },
      );
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { ok: false, message: "Corpo JSON inválido." },
      { status: 400 },
    );
  }

  const chainId = parseChainId(body.chainId);
  if (!chainId) {
    return NextResponse.json(
      { ok: false, message: "Chain ID inválido ou desabilitado." },
      { status: 400 },
    );
  }

  const contracts = getContractsForChain(chainId);
  if (!isCoreProtocolDeployed(chainId) || !contracts.reserveAttestation) {
    return NextResponse.json(
      { ok: false, message: "Módulo ReserveAttestation não implantado nesta rede." },
      { status: 400 },
    );
  }

  const rawToken = typeof body.token === "string" ? body.token.trim().toUpperCase() : "EURT";
  const symbol: RegulatedTokenSymbol =
    rawToken === "USDT" ? "USDt" : rawToken === "GBPT" ? "GBPt" : "EURt";
  const tokenAddress =
    symbol === "USDt"
      ? contracts.usdt
      : symbol === "GBPt"
        ? contracts.gbpt
        : contracts.eurt;
  if (!tokenAddress) {
    return NextResponse.json({ ok: false, message: "Token inválido." }, { status: 400 });
  }

  const base = loadBaseCustodianSnapshot();
  const chain = ALLOWED_CHAIN_MAP[chainId];
  const transport = getServerTransport(chainId);
  const publicClient = createPublicClient({ chain, transport, pollingInterval: 1_500 });

  const mode = typeof body.mode === "string" ? body.mode.trim().toLowerCase() : "reconcile";

  // Calcula ou atualiza override simulado de custódia quando preset/customReserveAtomic for enviado
  const preset = typeof body.preset === "string" ? body.preset.trim().toUpperCase() : "";
  const totalSupply = await publicClient.readContract({
    address: tokenAddress,
    abi: RegulatedTokenAbi,
    functionName: "totalSupply",
  });

  if (preset === "HEALTHY_100" || preset === "HEALTHY_120" || preset === "DEFICIT_95") {
    const targetReserve =
      preset === "HEALTHY_120"
        ? (totalSupply * 120n) / 100n
        : preset === "DEFICIT_95"
          ? (totalSupply * 95n) / 100n
          : totalSupply;
    memoryOverrides.set(`${chainId}:${symbol}`, {
      reserveAtomic: targetReserve,
      snapshotId: `SNAP-SIM-${preset}-${Date.now()}`,
      updatedAt: new Date().toISOString(),
    });
  } else if (typeof body.customReserveAtomic === "string" && /^\d{1,30}$/.test(body.customReserveAtomic.trim())) {
    const val = BigInt(body.customReserveAtomic.trim());
    memoryOverrides.set(`${chainId}:${symbol}`, {
      reserveAtomic: val,
      snapshotId: `SNAP-SIM-CUSTOM-${Date.now()}`,
      updatedAt: new Date().toISOString(),
    });
  }

  if (mode === "update_mock") {
    const status = await buildCustodianStatus(chainId);
    return NextResponse.json(
      {
        ...status,
        message: `Saldo simulado do custodiante para ${symbol} atualizado. Execute a reconciliação para publicar on-chain.`,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  // Modo reconcile: assina on-chain exclusivamente via ATTESTER_ROLE quando SANDBOX_ENABLED=true
  if (process.env.SANDBOX_ENABLED !== "true") {
    return NextResponse.json(
      {
        ok: false,
        message:
          "Reconciliação automática via servidor requer SANDBOX_ENABLED=true. Execute via CLI (`npm run reserve:reconcile -- --once`) ou carteira ATTESTER_ROLE.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const attesterAccount = resolveAttesterAccount(chainId);
    const walletClient = createWalletClient({
      account: attesterAccount,
      chain,
      transport,
    });

    const cust = getEffectiveCustodianReserve(chainId, symbol, base);
    const latestBlock = await publicClient.getBlock({ blockTag: "latest" });
    const wallTs = BigInt(Math.floor(Date.now() / 1000));
    const nowTs = latestBlock.timestamp > wallTs ? latestBlock.timestamp : wallTs;
    const validUntil = nowTs + RESERVE_VALIDITY_SECONDS;

    const reportHash = keccak256(
      stringToHex(
        [
          "VAULT_POR_V2",
          base.custodianId,
          cust.snapshotId,
          symbol,
          cust.accountRef,
          cust.reserveAtomic.toString(),
          latestBlock.number.toString(),
        ].join("|"),
      ),
    );

    const { request } = await publicClient.simulateContract({
      address: contracts.reserveAttestation,
      abi: ReserveAttestationAbi,
      functionName: "publishAttestation",
      args: [tokenAddress, cust.reserveAtomic, validUntil, reportHash],
      account: attesterAccount,
    });

    const nonce = await publicClient.getTransactionCount({
      address: attesterAccount.address,
      blockTag: "pending",
    });
    const txHash: Hash = await walletClient.writeContract({
      ...request,
      nonce,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

    const updatedStatus = await buildCustodianStatus(chainId);
    const isDeficit = cust.reserveAtomic < totalSupply;

    return NextResponse.json(
      {
        ok: receipt.status === "success",
        txHash,
        explorerUrl: getExplorerTxUrl(chainId, txHash),
        attesterAddress: attesterAccount.address,
        reportHash,
        publishedReserveAtomic: cust.reserveAtomic.toString(),
        message: isDeficit
          ? `Reconciliação publicada por ATTESTER_ROLE (${symbol} em déficit). Pausa automática acionada on-chain se ativa.`
          : `Reconciliação Custodiante → On-Chain concluída para ${symbol} via ATTESTER_ROLE.`,
        status: updatedStatus,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    const decoded = decodeProtocolError(err, { tokenSymbol: symbol });
    return NextResponse.json(
      {
        ok: false,
        txHash: null,
        explorerUrl: null,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
        message: decoded.translated.messagePtBr,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}
