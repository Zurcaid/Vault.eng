#!/usr/bin/env node
/**
 * Serviço Automatizado Off-Chain de Prova de Lastro (Custodiante Simulado -> ReserveAttestation).
 *
 * Modos de uso:
 *   node scripts/custodian/reserve-attester-service.mjs --once --dry-run
 *   node scripts/custodian/reserve-attester-service.mjs --once --chain base-sepolia
 *   node scripts/custodian/reserve-attester-service.mjs --watch --interval 60 --chain base-sepolia
 *
 * Flags:
 *   --once                         Executa 1 ciclo completo de reconciliação e encerra (padrão)
 *   --watch                        Mantém execução contínua em daemon
 *   --interval <segundos>          Intervalo entre ciclos no modo --watch (padrão: 60)
 *   --dry-run                      Reconcilia e imprime o diagnóstico sem assinar transações
 *   --chain <base-sepolia|anvil|sepolia> Rede alvo (padrão: base-sepolia)
 *   --custodian-file <caminho>     JSON do custodiante simulado (padrão: scripts/custodian/mock-custodian.json)
 *   --validity-days <dias>         Janela de validade das novas atestações (padrão: 30)
 *   --renewal-margin-seconds <s>   Margem antes da expiração para renovação preventiva (padrão: 86400)
 *
 * Segurança:
 *   - Nunca imprime chaves privadas ou mnemônicos.
 *   - Assina exclusivamente com ATTESTER_PRIVATE_KEY ou derivação HD índice 13 de DEMO_MNEMONIC.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  parseAbi,
  stringToHex,
} from "viem";
import { mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { anvil, baseSepolia, sepolia } from "viem/chains";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..", "..");

const ATTESTER_DERIVATION_INDEX = 13;
const ANVIL_DEFAULT_MNEMONIC =
  "test test test test test test test test test test test junk";

const TOKEN_ABI = parseAbi([
  "function totalSupply() view returns (uint256)",
  "function paused() view returns (bool)",
  "function symbol() view returns (string)",
]);

const RESERVE_ATTESTATION_ABI = parseAbi([
  "function getReserveHealth(address token) view returns (bool healthy, uint8 reason, uint256 currentSupply, uint256 attestedReserve, uint64 validUntil, bool tokenPaused)",
  "function getLatestAttestation(address token) view returns ((uint256 attestedReserve, uint64 attestedAt, uint64 validUntil, address auditor, bytes32 reportHash))",
  "function autoPauseEnabled(address token) view returns (bool)",
  "function publishAttestation(address token, uint256 attestedReserve, uint64 validUntil, bytes32 reportHash)",
  "function checkAndEnforceReserve(address token) returns (bool)",
]);

const REASON_LABELS = {
  0: "NONE (Saudável)",
  1: "RESERVE_DEFICIT",
  2: "ATTESTATION_EXPIRED",
  3: "NO_ATTESTATION",
};

function stripQuotes(val) {
  return String(val ?? "")
    .trim()
    .replace(/^["']|["']$/g, "");
}

function loadDotEnvIfPresent() {
  const envPath = path.join(ROOT_DIR, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (!line || /^\s*#/.test(line)) continue;
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const key = match[1];
    if (process.env[key] === undefined) {
      process.env[key] = stripQuotes(match[2]);
    }
  }
}

function parseCliArgs(argv) {
  const opts = {
    watch: false,
    intervalSeconds: 60,
    dryRun: false,
    chain: "base-sepolia",
    custodianFile: path.join(__dirname, "mock-custodian.json"),
    validityDays: 30,
    renewalMarginSeconds: 86_400,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--once") {
      opts.watch = false;
    } else if (arg === "--watch") {
      opts.watch = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--interval" && argv[i + 1]) {
      opts.intervalSeconds = Math.max(5, Number(argv[++i]) || 60);
    } else if (arg === "--chain" && argv[i + 1]) {
      opts.chain = argv[++i].trim().toLowerCase();
    } else if (arg === "--custodian-file" && argv[i + 1]) {
      opts.custodianFile = path.resolve(argv[++i]);
    } else if (arg === "--validity-days" && argv[i + 1]) {
      opts.validityDays = Math.max(1, Number(argv[++i]) || 30);
    } else if (arg === "--renewal-margin-seconds" && argv[i + 1]) {
      opts.renewalMarginSeconds = Math.max(0, Number(argv[++i]) || 86_400);
    }
  }
  return opts;
}

function resolveNetwork(chainArg) {
  if (chainArg === "anvil" || chainArg === "31337" || chainArg === "local") {
    return {
      chainId: 31337,
      chain: anvil,
      rpcUrl: stripQuotes(process.env.ANVIL_RPC_URL) || "http://127.0.0.1:8545",
      explorerTxBase: null,
    };
  }
  if (chainArg === "sepolia" || chainArg === "11155111" || chainArg === "eth-sepolia") {
    return {
      chainId: 11155111,
      chain: sepolia,
      rpcUrl:
        stripQuotes(process.env.ETH_SEPOLIA_RPC_URL) ||
        stripQuotes(process.env.NEXT_PUBLIC_ETH_SEPOLIA_RPC_URL) ||
        "https://ethereum-sepolia-rpc.publicnode.com",
      explorerTxBase: "https://sepolia.etherscan.io/tx/",
    };
  }
  return {
    chainId: 84532,
    chain: baseSepolia,
    rpcUrl:
      stripQuotes(process.env.BASE_SEPOLIA_RPC_URL) ||
      stripQuotes(process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL) ||
      "https://sepolia.base.org",
    explorerTxBase: "https://sepolia.basescan.org/tx/",
  };
}

function resolveAttesterAccount(chainId) {
  const envPk = stripQuotes(process.env.ATTESTER_PRIVATE_KEY);
  if (envPk) {
    const pk = envPk.startsWith("0x") || envPk.startsWith("0X") ? `0x${envPk.slice(2)}` : `0x${envPk}`;
    return privateKeyToAccount(pk);
  }
  const envMnemonic = stripQuotes(process.env.DEMO_MNEMONIC);
  if (envMnemonic) {
    return mnemonicToAccount(envMnemonic, { addressIndex: ATTESTER_DERIVATION_INDEX });
  }
  if (chainId === 31337) {
    return mnemonicToAccount(ANVIL_DEFAULT_MNEMONIC, { addressIndex: ATTESTER_DERIVATION_INDEX });
  }
  return null;
}

function formatAtomic6(amount) {
  const neg = amount < 0n;
  const abs = neg ? -amount : amount;
  const whole = (abs / 1_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const frac = (abs % 1_000_000n).toString().padStart(6, "0");
  return `${neg ? "-" : ""}${whole},${frac}`;
}

function formatCoveragePct(reserve, supply) {
  if (supply === 0n) return reserve > 0n ? "100,00%" : "0,00%";
  const bps = (reserve * 10_000n) / supply;
  return `${(Number(bps) / 100).toFixed(2).replace(".", ",")}%`;
}

function computeDeterministicReportHash({ custodianId, snapshotId, symbol, accountRef, reserveAtomic, blockNumber }) {
  const canonical = [
    "VAULT_POR_V2",
    custodianId,
    snapshotId,
    symbol,
    accountRef,
    reserveAtomic.toString(),
    blockNumber.toString(),
  ].join("|");
  return keccak256(stringToHex(canonical));
}

async function runReconciliationCycle(opts, net, deployment) {
  const custodian = JSON.parse(fs.readFileSync(opts.custodianFile, "utf8"));
  const reserveAttestationAddr = deployment.contracts?.reserveAttestation;
  if (!reserveAttestationAddr) {
    throw new Error(`Contrato ReserveAttestation ausente em contracts/deployments/${net.chainId}.json`);
  }

  const publicClient = createPublicClient({
    chain: net.chain,
    transport: http(net.rpcUrl, { timeout: 20_000 }),
  });

  const attesterAccount = opts.dryRun ? null : resolveAttesterAccount(net.chainId);
  if (!opts.dryRun && !attesterAccount) {
    throw new Error(
      "Nenhuma conta ATTESTER_ROLE configurada (defina DEMO_MNEMONIC ou ATTESTER_PRIVATE_KEY no .env).",
    );
  }

  const walletClient = attesterAccount
    ? createWalletClient({
        account: attesterAccount,
        chain: net.chain,
        transport: http(net.rpcUrl, { timeout: 20_000 }),
      })
    : null;

  const latestBlock = await publicClient.getBlock({ blockTag: "latest" });
  const nowTs = latestBlock.timestamp;

  console.log("==============================================================================");
  console.log(
    `[ReserveAttesterService] Ciclo de Reconciliação | Rede: ${deployment.networkName} (${net.chainId}) | Bloco #${latestBlock.number}`,
  );
  console.log(
    `  Custodiante: ${custodian.custodianId} (${custodian.snapshotId}) | Modo: ${opts.dryRun ? "DRY-RUN (sem envio)" : `LIVE (ATTESTER ${attesterAccount.address})`}`,
  );
  console.log("==============================================================================");

  const tokenList = [
    { symbol: "EURt", address: deployment.contracts.eurt },
    { symbol: "USDt", address: deployment.contracts.usdt },
    { symbol: "GBPt", address: deployment.contracts.gbpt },
  ];

  let actionsRequired = 0;
  let actionsExecuted = 0;

  for (const token of tokenList) {
    const assetEntry = custodian.assets?.[token.symbol];
    if (!token.address || !assetEntry) {
      console.log(`  [${token.symbol}] Ignorado (endereço ou entrada no custodiante ausente).`);
      continue;
    }

    const custodianReserve = BigInt(assetEntry.reserveAmountAtomic);
    const [totalSupply, paused, health, latestReport, autoPauseEnabled] = await Promise.all([
      publicClient.readContract({ address: token.address, abi: TOKEN_ABI, functionName: "totalSupply" }),
      publicClient.readContract({ address: token.address, abi: TOKEN_ABI, functionName: "paused" }),
      publicClient.readContract({
        address: reserveAttestationAddr,
        abi: RESERVE_ATTESTATION_ABI,
        functionName: "getReserveHealth",
        args: [token.address],
      }),
      publicClient.readContract({
        address: reserveAttestationAddr,
        abi: RESERVE_ATTESTATION_ABI,
        functionName: "getLatestAttestation",
        args: [token.address],
      }),
      publicClient.readContract({
        address: reserveAttestationAddr,
        abi: RESERVE_ATTESTATION_ABI,
        functionName: "autoPauseEnabled",
        args: [token.address],
      }),
    ]);

    const [healthy, reasonCode] = health;
    const onChainReserve = latestReport.attestedReserve;
    const attestedAt = latestReport.attestedAt;
    const validUntil = latestReport.validUntil;

    const secondsRemaining = validUntil > nowTs ? validUntil - nowTs : 0n;
    const isMissing = attestedAt === 0n;
    const isExpired = !isMissing && nowTs >= validUntil;
    const isExpiringSoon = !isMissing && !isExpired && secondsRemaining <= BigInt(opts.renewalMarginSeconds);
    const hasDivergence = custodianReserve !== onChainReserve;
    const hasDeficit = custodianReserve < totalSupply;

    const needsAttestation = isMissing || isExpired || isExpiringSoon || hasDivergence;
    const needsWatchdog = !healthy && autoPauseEnabled && !paused && totalSupply > 0n;

    const reportHash = computeDeterministicReportHash({
      custodianId: custodian.custodianId,
      snapshotId: custodian.snapshotId,
      symbol: token.symbol,
      accountRef: assetEntry.accountRef,
      reserveAtomic: custodianReserve,
      blockNumber: latestBlock.number,
    });

    const reasons = [];
    if (isMissing) reasons.push("SEM_ATESTACAO");
    if (isExpired) reasons.push("EXPIRADA");
    if (isExpiringSoon) reasons.push("RENOVACAO_PREVENTIVA");
    if (hasDivergence) reasons.push("DIVERGENCIA_CUSTODIANTE_ONCHAIN");
    if (hasDeficit) reasons.push("DEFICIT_CUSTODIA");

    console.log(`\n  [${token.symbol}] ${token.address}`);
    console.log(
      `    Custodiante (${assetEntry.accountRef}): ${formatAtomic6(custodianReserve)} ${token.symbol} | On-Chain Supply: ${formatAtomic6(totalSupply)} ${token.symbol} | Cobertura Custodiante: ${formatCoveragePct(custodianReserve, totalSupply)}`,
    );
    console.log(
      `    Última Atestação On-Chain: ${formatAtomic6(onChainReserve)} ${token.symbol} | Saúde: ${healthy ? "HEALTHY" : REASON_LABELS[Number(reasonCode)] ?? reasonCode} | Pausado: ${paused ? "SIM" : "NÃO"} | Auto-Pausa: ${autoPauseEnabled ? "ATIVA" : "INATIVA"}`,
    );
    console.log(
      `    Validade restante: ${secondsRemaining.toString()}s | Ação: ${needsAttestation ? `PUBLICAR_ATESTACAO (${reasons.join(", ")})` : "SINCRONIZADO (nenhuma transação necessária)"}`,
    );

    if (needsAttestation) {
      actionsRequired++;
      if (opts.dryRun) {
        console.log(`    [DRY-RUN] Simulando publishAttestation(reserve=${custodianReserve}, hash=${reportHash})`);
      } else if (walletClient) {
        const validUntilNext = nowTs + BigInt(opts.validityDays) * 86_400n;
        const hash = await walletClient.writeContract({
          address: reserveAttestationAddr,
          abi: RESERVE_ATTESTATION_ABI,
          functionName: "publishAttestation",
          args: [token.address, custodianReserve, validUntilNext, reportHash],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        actionsExecuted++;
        console.log(
          `    [ENVIADO] publishAttestation confirmado (status=${receipt.status}) | tx=${hash}${net.explorerTxBase ? ` (${net.explorerTxBase}${hash})` : ""}`,
        );
      }
    } else if (needsWatchdog) {
      actionsRequired++;
      if (opts.dryRun) {
        console.log("    [DRY-RUN] Watchdog checkAndEnforceReserve seria acionado.");
      } else if (walletClient) {
        const hash = await walletClient.writeContract({
          address: reserveAttestationAddr,
          abi: RESERVE_ATTESTATION_ABI,
          functionName: "checkAndEnforceReserve",
          args: [token.address],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        actionsExecuted++;
        console.log(
          `    [WATCHDOG] checkAndEnforceReserve confirmado (status=${receipt.status}) | tx=${hash}`,
        );
      }
    }
  }

  console.log("\n==============================================================================");
  console.log(
    `[ReserveAttesterService] Resumo do Ciclo: ${actionsRequired} ação(ões) identificada(s), ${actionsExecuted} executada(s).`,
  );
  console.log("==============================================================================");
}

async function main() {
  loadDotEnvIfPresent();
  const opts = parseCliArgs(process.argv.slice(2));
  const net = resolveNetwork(opts.chain);
  const deployPath = path.join(ROOT_DIR, "contracts", "deployments", `${net.chainId}.json`);
  if (!fs.existsSync(deployPath)) {
    console.error(`[ReserveAttesterService] Erro: deployment não encontrado em ${deployPath}`);
    process.exit(1);
  }
  const deployment = JSON.parse(fs.readFileSync(deployPath, "utf8"));

  await runReconciliationCycle(opts, net, deployment);

  if (opts.watch) {
    console.log(`[ReserveAttesterService] Modo daemon ativo (intervalo: ${opts.intervalSeconds}s). Ctrl+C para encerrar.`);
    setInterval(async () => {
      try {
        await runReconciliationCycle(opts, net, deployment);
      } catch (err) {
        console.error("[ReserveAttesterService] Erro no ciclo:", err instanceof Error ? err.message : err);
      }
    }, opts.intervalSeconds * 1000);
  }
}

main().catch((err) => {
  console.error("[ReserveAttesterService] Falha fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
