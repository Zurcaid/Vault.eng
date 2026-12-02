#!/usr/bin/env node
/**
 * Pipeline automático de sincronização de metadados de deploy (Foundry -> Next.js / viem / wagmi).
 *
 * Lê de forma determinística (sem dependência de locale) para cada rede suportada
 * (`31337` Anvil, `84532` Base Sepolia, `11155111` Ethereum Sepolia):
 *   - `contracts/deployments/<chainId>.json`           -> contratos, deployedAt, deployedBlock, deployer, feeCollector
 *   - `contracts/deployments/<chainId>.wallets.json`   -> mapa público `demoWallets` (`W1..W9`, zero chaves privadas)
 *   - `contracts/deployments/<chainId>.proofs.json`    -> metadados públicos das Provas 1..4 (opcional)
 *   - `contracts/deployments/<chainId>.blocked-proofs.json` -> metadados públicos das Provas B1/B2 (opcional)
 *
 * Flags:
 *   - `--exclude-local`: ignora `31337*.json`, mantendo `[ANVIL_CHAIN_ID]` como fallback `null`
 *                        no arquivo versionado `web/src/config/deployments.generated.ts`.
 *
 * Sem dependências externas (Node.js ESM puro).
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const DEPLOYMENTS_DIR = path.join(ROOT_DIR, "contracts", "deployments");
const OUT_FILE = path.join(ROOT_DIR, "web", "src", "config", "deployments.generated.ts");

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;

/** @type {readonly { chainId: number; constName: string; defaultNetworkName: string }[]} */
const SUPPORTED_NETWORKS = [
  { chainId: 31337, constName: "ANVIL_CHAIN_ID", defaultNetworkName: "anvil" },
  { chainId: 84532, constName: "BASE_SEPOLIA_CHAIN_ID", defaultNetworkName: "base-sepolia" },
  { chainId: 11155111, constName: "ETH_SEPOLIA_CHAIN_ID", defaultNetworkName: "sepolia" },
];

const CONTRACT_KEYS = [
  "identityRegistry",
  "complianceEngine",
  "eurt",
  "usdt",
  "gbpt",
  "secondaryMarket",
  "reserveAttestation",
];

const DEMO_WALLET_KEYS = ["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8", "W9"];

/**
 * Normaliza um endereço EVM: retorna `null` se ausente, inválido ou zero address.
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeAddress(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!ADDRESS_REGEX.test(trimmed)) return null;
  if (trimmed.toLowerCase() === ZERO_ADDRESS) return null;
  return trimmed;
}

/**
 * Normaliza um hash 32-byte (`0x...`).
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeHash(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HASH_REGEX.test(trimmed) ? trimmed : null;
}

/**
 * Normaliza um inteiro não-negativo finito.
 * @param {unknown} value
 * @param {boolean} allowZero
 * @returns {number | null}
 */
function normalizeNonNegativeInt(value, allowZero = true) {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  if (!Number.isSafeInteger(num)) return null;
  if (allowZero ? num < 0 : num <= 0) return null;
  return num;
}

/**
 * Carrega o mapa público `W1..W9` de `<chainId>.wallets.json` (retorna `null` se ausente ou incompleto).
 * @param {number} chainId
 * @param {boolean} skip
 * @returns {Record<string, string> | null}
 */
function loadDemoWallets(chainId, skip) {
  if (skip) return null;
  const walletsPath = path.join(DEPLOYMENTS_DIR, `${chainId}.wallets.json`);
  if (!fs.existsSync(walletsPath)) return null;

  const parsed = JSON.parse(fs.readFileSync(walletsPath, "utf8"));
  if (Number(parsed.chainId) !== chainId) {
    console.error(
      `[sync-deployments] Erro: chainId divergente em ${walletsPath} (esperado ${chainId}, encontrado ${parsed.chainId}).`,
    );
    process.exit(1);
  }

  /** @type {Record<string, string>} */
  const map = {};
  for (const key of DEMO_WALLET_KEYS) {
    const addr = normalizeAddress(parsed.wallets?.[key]);
    if (!addr) {
      console.error(
        `[sync-deployments] Erro: carteira pública ${key} ausente ou inválida em ${walletsPath}.`,
      );
      process.exit(1);
    }
    map[key] = addr;
  }
  return map;
}

/**
 * Carrega metadados públicos de `<chainId>.proofs.json` (retorna `null` se ausente).
 * @param {number} chainId
 * @param {boolean} skip
 */
function loadProofs(chainId, skip) {
  if (skip) return null;
  const proofsPath = path.join(DEPLOYMENTS_DIR, `${chainId}.proofs.json`);
  if (!fs.existsSync(proofsPath)) return null;

  const parsed = JSON.parse(fs.readFileSync(proofsPath, "utf8"));
  if (Number(parsed.chainId) !== chainId) {
    console.error(
      `[sync-deployments] Erro: chainId divergente em ${proofsPath} (esperado ${chainId}, encontrado ${parsed.chainId}).`,
    );
    process.exit(1);
  }

  const p1 = parsed.proof1P2P;
  const p2 = parsed.proof2AuditM1;
  const p3 = parsed.proof3DvP;
  const p4 = parsed.proof4OpenDemo;
  const bal = parsed.postBalances;
  if (!p1 || !p2 || !p3 || !p4 || !bal) return null;

  return {
    generatedAt: normalizeNonNegativeInt(parsed.generatedAt, false) ?? 0,
    proof1P2P: {
      token: normalizeAddress(p1.token),
      from: normalizeAddress(p1.from),
      to: normalizeAddress(p1.to),
      amount: String(p1.amount),
    },
    proof2AuditM1: {
      token: normalizeAddress(p2.token),
      from: normalizeAddress(p2.from),
      to: normalizeAddress(p2.to),
      amount: String(p2.amount),
      primaryCode: Number(p2.primaryCode),
      failureMask: Number(p2.failureMask),
      failureMaskHex: String(p2.failureMaskHex ?? "0x0C00"),
      maxAllowedAmount: String(p2.maxAllowedAmount),
    },
    proof3DvP: {
      offerId: Number(p3.offerId),
      bidId: Number(p3.bidId),
      seller: normalizeAddress(p3.seller),
      buyer: normalizeAddress(p3.buyer),
      baseAmountEurt: String(p3.baseAmountEurt),
      grossPriceUsdt: String(p3.grossPriceUsdt),
      sellerNetUsdt: String(p3.sellerNetUsdt),
      platformFeeUsdt: String(p3.platformFeeUsdt),
    },
    proof4OpenDemo: {
      offerId: Number(p4.offerId),
      bidId: Number(p4.bidId),
      seller: normalizeAddress(p4.seller),
      buyer: normalizeAddress(p4.buyer),
      baseAmountEurt: String(p4.baseAmountEurt),
      grossPriceUsdt: String(p4.grossPriceUsdt),
    },
  };
}

/**
 * Carrega metadados públicos de `<chainId>.blocked-proofs.json` (retorna `null` se ausente).
 * @param {number} chainId
 * @param {boolean} skip
 */
function loadBlockedProofs(chainId, skip) {
  if (skip) return null;
  const blockedPath = path.join(DEPLOYMENTS_DIR, `${chainId}.blocked-proofs.json`);
  if (!fs.existsSync(blockedPath)) return null;

  const parsed = JSON.parse(fs.readFileSync(blockedPath, "utf8"));
  if (Number(parsed.chainId) !== chainId) {
    console.error(
      `[sync-deployments] Erro: chainId divergente em ${blockedPath} (esperado ${chainId}, encontrado ${parsed.chainId}).`,
    );
    process.exit(1);
  }

  const b1 = parsed.proofB1LockupRevert;
  const b2 = parsed.proofB2UnregisteredRevert;
  if (!b1 || !b2) return null;

  const b1Hash = normalizeHash(b1.txHash);
  const b2Hash = normalizeHash(b2.txHash);
  if (!b1Hash || !b2Hash) return null;

  return {
    token: normalizeAddress(parsed.token),
    proofB1LockupRevert: {
      from: normalizeAddress(b1.from),
      to: normalizeAddress(b1.to),
      amount: String(b1.amount),
      expectedError: String(b1.expectedError),
      errorSelector: typeof b1.errorSelector === "string" ? b1.errorSelector : null,
      status: Number(b1.status),
      txHash: b1Hash,
      blockNumber: Number(b1.blockNumber),
      gasUsed: Number(b1.gasUsed),
      explorerUrl: typeof b1.explorerUrl === "string" ? b1.explorerUrl : null,
    },
    proofB2UnregisteredRevert: {
      from: normalizeAddress(b2.from),
      to: normalizeAddress(b2.to),
      amount: String(b2.amount),
      expectedError: String(b2.expectedError),
      errorSelector: typeof b2.errorSelector === "string" ? b2.errorSelector : null,
      status: Number(b2.status),
      txHash: b2Hash,
      blockNumber: Number(b2.blockNumber),
      gasUsed: Number(b2.gasUsed),
      explorerUrl: typeof b2.explorerUrl === "string" ? b2.explorerUrl : null,
    },
  };
}

/**
 * Serializa um objeto simples em JSON indentado determinístico (com prefixo de indentação).
 * @param {unknown} value
 * @param {number} indentSpaces
 */
function formatJsonBlock(value, indentSpaces) {
  if (value === null) return "null";
  const pad = " ".repeat(indentSpaces);
  return JSON.stringify(value, null, 2)
    .split("\n")
    .map((line, idx) => (idx === 0 ? line : `${pad}${line}`))
    .join("\n");
}

function main() {
  const excludeLocal = process.argv.includes("--exclude-local");

  const records = [];

  for (const net of SUPPORTED_NETWORKS) {
    const filePath = path.join(DEPLOYMENTS_DIR, `${net.chainId}.json`);
    const shouldSkipLocal = excludeLocal && net.chainId === 31337;

    if (!shouldSkipLocal && fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw);

      if (Number(parsed.chainId) !== net.chainId) {
        console.error(
          `[sync-deployments] Erro: chainId divergente em ${filePath} (esperado ${net.chainId}, encontrado ${parsed.chainId}).`,
        );
        process.exit(1);
      }

      /** @type {Record<string, string | null>} */
      const contracts = {};
      for (const key of CONTRACT_KEYS) {
        contracts[key] = normalizeAddress(parsed.contracts?.[key]);
      }

      records.push({
        chainId: net.chainId,
        constName: net.constName,
        networkName:
          typeof parsed.networkName === "string" && parsed.networkName.trim().length > 0
            ? parsed.networkName.trim()
            : net.defaultNetworkName,
        deployedAt: normalizeNonNegativeInt(parsed.deployedAt, false),
        deployedBlock: normalizeNonNegativeInt(parsed.deployedBlock, true),
        deployer: normalizeAddress(parsed.deployer),
        feeCollector: normalizeAddress(parsed.feeCollector),
        contracts,
        demoWallets: loadDemoWallets(net.chainId, shouldSkipLocal),
        proofs: loadProofs(net.chainId, shouldSkipLocal),
        blockedProofs: loadBlockedProofs(net.chainId, shouldSkipLocal),
        loaded: true,
      });
    } else {
      /** @type {Record<string, string | null>} */
      const emptyContracts = {};
      for (const key of CONTRACT_KEYS) {
        emptyContracts[key] = null;
      }

      records.push({
        chainId: net.chainId,
        constName: net.constName,
        networkName: net.defaultNetworkName,
        deployedAt: null,
        deployedBlock: null,
        deployer: null,
        feeCollector: null,
        contracts: emptyContracts,
        demoWallets: null,
        proofs: null,
        blockedProofs: null,
        loaded: false,
      });
    }
  }

  const lines = [
    "// Arquivo gerado automaticamente por scripts/sync-deployments.mjs — NÃO EDITAR MANUALMENTE.",
    "// Fonte: contracts/deployments/<chainId>{,.wallets,.proofs,.blocked-proofs}.json",
    "//        (com fallback null para redes ainda não implantadas ou excluídas via --exclude-local).",
    "",
    'import type { Address, Hash } from "viem";',
    "import {",
    "  ANVIL_CHAIN_ID,",
    "  BASE_SEPOLIA_CHAIN_ID,",
    "  ETH_SEPOLIA_CHAIN_ID,",
    "  type SupportedChainId,",
    '} from "./chains";',
    "",
    'export type DemoWalletId = "W1" | "W2" | "W3" | "W4" | "W5" | "W6" | "W7" | "W8" | "W9";',
    "",
    "export type DemoWalletsMap = Readonly<Record<DemoWalletId, Address>>;",
    "",
    "export interface GeneratedDeploymentAddresses {",
    "  identityRegistry: Address | null;",
    "  complianceEngine: Address | null;",
    "  eurt: Address | null;",
    "  usdt: Address | null;",
    "  gbpt: Address | null;",
    "  secondaryMarket: Address | null;",
    "  reserveAttestation: Address | null;",
    "}",
    "",
    "export interface GeneratedProofsRecord {",
    "  generatedAt: number;",
    "  proof1P2P: {",
    "    token: Address | null;",
    "    from: Address | null;",
    "    to: Address | null;",
    "    amount: string;",
    "  };",
    "  proof2AuditM1: {",
    "    token: Address | null;",
    "    from: Address | null;",
    "    to: Address | null;",
    "    amount: string;",
    "    primaryCode: number;",
    "    failureMask: number;",
    "    failureMaskHex: string;",
    "    maxAllowedAmount: string;",
    "  };",
    "  proof3DvP: {",
    "    offerId: number;",
    "    bidId: number;",
    "    seller: Address | null;",
    "    buyer: Address | null;",
    "    baseAmountEurt: string;",
    "    grossPriceUsdt: string;",
    "    sellerNetUsdt: string;",
    "    platformFeeUsdt: string;",
    "  };",
    "  proof4OpenDemo: {",
    "    offerId: number;",
    "    bidId: number;",
    "    seller: Address | null;",
    "    buyer: Address | null;",
    "    baseAmountEurt: string;",
    "    grossPriceUsdt: string;",
    "  };",
    "}",
    "",
    "export interface GeneratedBlockedProofItem {",
    "  from: Address | null;",
    "  to: Address | null;",
    "  amount: string;",
    "  expectedError: string;",
    "  errorSelector: string | null;",
    "  status: number;",
    "  txHash: Hash;",
    "  blockNumber: number;",
    "  gasUsed: number;",
    "  explorerUrl: string | null;",
    "}",
    "",
    "export interface GeneratedBlockedProofsRecord {",
    "  token: Address | null;",
    "  proofB1LockupRevert: GeneratedBlockedProofItem;",
    "  proofB2UnregisteredRevert: GeneratedBlockedProofItem;",
    "}",
    "",
    "export interface GeneratedDeploymentRecord {",
    "  chainId: SupportedChainId;",
    "  networkName: string;",
    "  deployedAt: number | null;",
    "  deployedBlock: number | null;",
    "  deployer: Address | null;",
    "  feeCollector: Address | null;",
    "  contracts: GeneratedDeploymentAddresses;",
    "  demoWallets: DemoWalletsMap | null;",
    "  proofs: GeneratedProofsRecord | null;",
    "  blockedProofs: GeneratedBlockedProofsRecord | null;",
    "}",
    "",
    "export const GENERATED_DEPLOYMENTS: Readonly<",
    "  Record<SupportedChainId, GeneratedDeploymentRecord>",
    "> = {",
  ];

  for (const rec of records) {
    lines.push(`  [${rec.constName}]: {`);
    lines.push(`    chainId: ${rec.constName},`);
    lines.push(`    networkName: ${JSON.stringify(rec.networkName)},`);
    lines.push(`    deployedAt: ${rec.deployedAt === null ? "null" : String(rec.deployedAt)},`);
    lines.push(`    deployedBlock: ${rec.deployedBlock === null ? "null" : String(rec.deployedBlock)},`);
    lines.push(`    deployer: ${rec.deployer === null ? "null" : JSON.stringify(rec.deployer)},`);
    lines.push(`    feeCollector: ${rec.feeCollector === null ? "null" : JSON.stringify(rec.feeCollector)},`);
    lines.push("    contracts: {");
    for (const key of CONTRACT_KEYS) {
      const v = rec.contracts[key];
      lines.push(`      ${key}: ${v === null ? "null" : JSON.stringify(v)},`);
    }
    lines.push("    },");
    lines.push(`    demoWallets: ${formatJsonBlock(rec.demoWallets, 4)},`);
    lines.push(`    proofs: ${formatJsonBlock(rec.proofs, 4)},`);
    lines.push(`    blockedProofs: ${formatJsonBlock(rec.blockedProofs, 4)},`);
    lines.push("  },");
  }

  lines.push("};");
  lines.push("");

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, lines.join("\n"), "utf8");

  console.log(
    `[sync-deployments] web/src/config/deployments.generated.ts atualizado${excludeLocal ? " (--exclude-local)" : ""}:`,
  );
  for (const rec of records) {
    const details = rec.loaded
      ? `sincronizado (bloco=${rec.deployedBlock ?? "null"}, wallets=${rec.demoWallets ? "W1..W9" : "null"}, proofs=${rec.proofs ? "ok" : "null"}, blocked=${rec.blockedProofs ? "ok" : "null"})`
      : "fallback null";
    console.log(`  - ${rec.networkName} (${rec.chainId}): ${details}`);
  }
}

main();
