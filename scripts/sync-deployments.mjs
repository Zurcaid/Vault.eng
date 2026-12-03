#!/usr/bin/env node
/**
 * Pipeline automático de sincronização de metadados de deploy (Foundry -> Next.js / viem / wagmi).
 *
 * Lê de forma determinística para cada rede suportada
 * (`31337` Anvil, `84532` Base Sepolia, `11155111` Ethereum Sepolia):
 *   - `contracts/deployments/<chainId>.json`              -> contratos (incl. protocolTimelock), roles, config, deployedBlock
 *   - `contracts/deployments/<chainId>.wallets.json`      -> mapa público `demoWallets` (`W1..W9`, zero segredos)
 *   - `contracts/deployments/<chainId>.proofs.json`       -> Provas 1..4 (enriquecidas com txHash/blockNumber/explorerUrl do broadcast)
 *   - `contracts/deployments/<chainId>.blocked-proofs.json` -> Provas B1/B2 (`status = 0`)
 *
 * Flags:
 *   - `--exclude-local`: ignora `31337*.json`, mantendo `[ANVIL_CHAIN_ID]` como fallback `null`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const DEPLOYMENTS_DIR = path.join(ROOT_DIR, "contracts", "deployments");
const BROADCAST_DIR = path.join(ROOT_DIR, "contracts", "broadcast");
const OUT_FILE = path.join(ROOT_DIR, "web", "src", "config", "deployments.generated.ts");

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const ADDRESS_REGEX = /^0x[0-9a-fA-F]{40}$/;
const HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;

/** @type {readonly { chainId: number; constName: string; defaultNetworkName: string; explorerTxBase: string | null }[]} */
const SUPPORTED_NETWORKS = [
  { chainId: 31337, constName: "ANVIL_CHAIN_ID", defaultNetworkName: "anvil", explorerTxBase: null },
  {
    chainId: 84532,
    constName: "BASE_SEPOLIA_CHAIN_ID",
    defaultNetworkName: "base-sepolia",
    explorerTxBase: "https://sepolia.basescan.org/tx/",
  },
  {
    chainId: 11155111,
    constName: "ETH_SEPOLIA_CHAIN_ID",
    defaultNetworkName: "sepolia",
    explorerTxBase: "https://sepolia.etherscan.io/tx/",
  },
];

const CONTRACT_KEYS = [
  "identityRegistry",
  "complianceEngine",
  "eurt",
  "usdt",
  "gbpt",
  "secondaryMarket",
  "reserveAttestation",
  "protocolTimelock",
];

const ROLE_KEYS = ["admin", "compliance", "issuer", "governance", "attester", "timelock"];
const DEMO_WALLET_KEYS = ["W1", "W2", "W3", "W4", "W5", "W6", "W7", "W8", "W9"];

function normalizeAddress(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!ADDRESS_REGEX.test(trimmed)) return null;
  if (trimmed.toLowerCase() === ZERO_ADDRESS) return null;
  return trimmed;
}

function normalizeHash(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return HASH_REGEX.test(trimmed) ? trimmed : null;
}

function normalizeNonNegativeInt(value, allowZero = true) {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "string" && value.startsWith("0x") ? Number.parseInt(value, 16) : Number(value);
  if (!Number.isSafeInteger(num)) return null;
  if (allowZero ? num < 0 : num <= 0) return null;
  return num;
}

function buildTxRef(txHash, blockNumber, explorerTxBase) {
  const hash = normalizeHash(txHash);
  if (!hash) return null;
  const block = normalizeNonNegativeInt(blockNumber, true);
  return {
    txHash: hash,
    blockNumber: block,
    explorerUrl: explorerTxBase ? `${explorerTxBase}${hash}` : null,
  };
}

/**
 * Extrai metadados de transação (txHash, blockNumber, explorerUrl) do broadcast mais recente
 * de `GenerateProofs.s.sol` para enriquecer `proofs.json` e `deployments.generated.ts`.
 */
function extractGenerateProofsBroadcastRefs(chainId, explorerTxBase) {
  const broadcastPath = path.join(
    BROADCAST_DIR,
    "GenerateProofs.s.sol",
    String(chainId),
    "run-latest.json",
  );
  if (!fs.existsSync(broadcastPath)) return null;

  try {
    const parsed = JSON.parse(fs.readFileSync(broadcastPath, "utf8"));
    const txs = Array.isArray(parsed.transactions) ? parsed.transactions : [];
    const receipts = Array.isArray(parsed.receipts) ? parsed.receipts : [];

    /** @type {Map<string, number | null>} */
    const blockByHash = new Map();
    for (const r of receipts) {
      const h = normalizeHash(r?.transactionHash);
      if (h) {
        blockByHash.set(h.toLowerCase(), normalizeNonNegativeInt(r.blockNumber, true));
      }
    }

    const byFn = (fnPrefix) =>
      txs.filter((tx) => typeof tx?.function === "string" && tx.function.startsWith(fnPrefix));

    const toRef = (tx) => {
      if (!tx) return null;
      const hash = normalizeHash(tx.hash);
      if (!hash) return null;
      const block = blockByHash.get(hash.toLowerCase()) ?? null;
      return buildTxRef(hash, block, explorerTxBase);
    };

    const transfers = byFn("transfer(");
    const audits = byFn("auditTransferAttempt(");
    const createOffers = byFn("createOffer(");
    const submitBids = byFn("submitBid(");
    const acceptBids = byFn("acceptBid(");

    return {
      proof1P2P: toRef(transfers[0]),
      proof2AuditM1: toRef(audits[0]),
      proof3CreateOffer: toRef(createOffers[0]),
      proof3SubmitBid: toRef(submitBids[0]),
      proof3AcceptBid: toRef(acceptBids[0]),
      proof4CreateOffer: toRef(createOffers[1]),
      proof4SubmitBid: toRef(submitBids[1]),
    };
  } catch {
    return null;
  }
}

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

function loadAndEnrichProofs(chainId, explorerTxBase, skip) {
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

  const bc = extractGenerateProofsBroadcastRefs(chainId, explorerTxBase);

  const pickRef = (existingObj, bcRef) => {
    if (bcRef) return bcRef;
    if (existingObj && existingObj.txHash) {
      return buildTxRef(existingObj.txHash, existingObj.blockNumber, explorerTxBase);
    }
    return null;
  };

  const p1Ref = pickRef(p1, bc?.proof1P2P);
  const p2Ref = pickRef(p2, bc?.proof2AuditM1);
  const p3CreateRef = pickRef(p3.createOfferTx, bc?.proof3CreateOffer);
  const p3SubmitRef = pickRef(p3.submitBidTx, bc?.proof3SubmitBid);
  const p3AcceptRef = pickRef(p3.acceptBidTx ?? p3, bc?.proof3AcceptBid);
  const p4CreateRef = pickRef(p4.createOfferTx, bc?.proof4CreateOffer);
  const p4SubmitRef = pickRef(p4.submitBidTx ?? p4, bc?.proof4SubmitBid);

  // Persiste o enriquecimento de volta no <chainId>.proofs.json quando houver dados novos do broadcast
  if (bc && (p1Ref || p2Ref || p3AcceptRef || p4SubmitRef)) {
    const enrichedFile = {
      ...parsed,
      proof1P2P: {
        ...p1,
        ...(p1Ref ?? {}),
      },
      proof2AuditM1: {
        ...p2,
        ...(p2Ref ?? {}),
      },
      proof3DvP: {
        ...p3,
        ...(p3AcceptRef ?? {}),
        ...(p3CreateRef ? { createOfferTx: p3CreateRef } : {}),
        ...(p3SubmitRef ? { submitBidTx: p3SubmitRef } : {}),
        ...(p3AcceptRef ? { acceptBidTx: p3AcceptRef } : {}),
      },
      proof4OpenDemo: {
        ...p4,
        ...(p4SubmitRef ?? {}),
        ...(p4CreateRef ? { createOfferTx: p4CreateRef } : {}),
        ...(p4SubmitRef ? { submitBidTx: p4SubmitRef } : {}),
      },
    };
    fs.writeFileSync(proofsPath, JSON.stringify(enrichedFile, null, 2) + "\n", "utf8");
  }

  return {
    generatedAt: normalizeNonNegativeInt(parsed.generatedAt, false) ?? 0,
    proof1P2P: {
      token: normalizeAddress(p1.token),
      from: normalizeAddress(p1.from),
      to: normalizeAddress(p1.to),
      amount: String(p1.amount),
      txHash: p1Ref?.txHash ?? null,
      blockNumber: p1Ref?.blockNumber ?? null,
      explorerUrl: p1Ref?.explorerUrl ?? null,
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
      txHash: p2Ref?.txHash ?? null,
      blockNumber: p2Ref?.blockNumber ?? null,
      explorerUrl: p2Ref?.explorerUrl ?? null,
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
      txHash: p3AcceptRef?.txHash ?? null,
      blockNumber: p3AcceptRef?.blockNumber ?? null,
      explorerUrl: p3AcceptRef?.explorerUrl ?? null,
      createOfferTx: p3CreateRef,
      submitBidTx: p3SubmitRef,
      acceptBidTx: p3AcceptRef,
    },
    proof4OpenDemo: {
      offerId: Number(p4.offerId),
      bidId: Number(p4.bidId),
      seller: normalizeAddress(p4.seller),
      buyer: normalizeAddress(p4.buyer),
      baseAmountEurt: String(p4.baseAmountEurt),
      grossPriceUsdt: String(p4.grossPriceUsdt),
      txHash: p4SubmitRef?.txHash ?? null,
      blockNumber: p4SubmitRef?.blockNumber ?? null,
      explorerUrl: p4SubmitRef?.explorerUrl ?? null,
      createOfferTx: p4CreateRef,
      submitBidTx: p4SubmitRef,
    },
  };
}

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

      /** @type {Record<string, string | null> | null} */
      let roles = null;
      if (parsed.roles && typeof parsed.roles === "object") {
        roles = {};
        for (const rk of ROLE_KEYS) {
          roles[rk] = normalizeAddress(parsed.roles[rk]);
        }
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
        timelockMinDelay: normalizeNonNegativeInt(parsed.config?.timelockMinDelay, true),
        adminTransferDelay: normalizeNonNegativeInt(parsed.config?.adminTransferDelay, true),
        deployer: normalizeAddress(parsed.deployer),
        feeCollector: normalizeAddress(parsed.feeCollector),
        contracts,
        roles,
        demoWallets: loadDemoWallets(net.chainId, shouldSkipLocal),
        proofs: loadAndEnrichProofs(net.chainId, net.explorerTxBase, shouldSkipLocal),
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
        timelockMinDelay: null,
        adminTransferDelay: null,
        deployer: null,
        feeCollector: null,
        contracts: emptyContracts,
        roles: null,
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
    "  protocolTimelock: Address | null;",
    "}",
    "",
    "export interface GeneratedProtocolRoles {",
    "  admin: Address | null;",
    "  compliance: Address | null;",
    "  issuer: Address | null;",
    "  governance: Address | null;",
    "  attester: Address | null;",
    "  timelock: Address | null;",
    "}",
    "",
    "export interface GeneratedProofTxRef {",
    "  txHash: Hash;",
    "  blockNumber: number | null;",
    "  explorerUrl: string | null;",
    "}",
    "",
    "export interface GeneratedProofsRecord {",
    "  generatedAt: number;",
    "  proof1P2P: {",
    "    token: Address | null;",
    "    from: Address | null;",
    "    to: Address | null;",
    "    amount: string;",
    "    txHash: Hash | null;",
    "    blockNumber: number | null;",
    "    explorerUrl: string | null;",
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
    "    txHash: Hash | null;",
    "    blockNumber: number | null;",
    "    explorerUrl: string | null;",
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
    "    txHash: Hash | null;",
    "    blockNumber: number | null;",
    "    explorerUrl: string | null;",
    "    createOfferTx: GeneratedProofTxRef | null;",
    "    submitBidTx: GeneratedProofTxRef | null;",
    "    acceptBidTx: GeneratedProofTxRef | null;",
    "  };",
    "  proof4OpenDemo: {",
    "    offerId: number;",
    "    bidId: number;",
    "    seller: Address | null;",
    "    buyer: Address | null;",
    "    baseAmountEurt: string;",
    "    grossPriceUsdt: string;",
    "    txHash: Hash | null;",
    "    blockNumber: number | null;",
    "    explorerUrl: string | null;",
    "    createOfferTx: GeneratedProofTxRef | null;",
    "    submitBidTx: GeneratedProofTxRef | null;",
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
    "  timelockMinDelay: number | null;",
    "  adminTransferDelay: number | null;",
    "  deployer: Address | null;",
    "  feeCollector: Address | null;",
    "  contracts: GeneratedDeploymentAddresses;",
    "  roles: GeneratedProtocolRoles | null;",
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
    lines.push(`    timelockMinDelay: ${rec.timelockMinDelay === null ? "null" : String(rec.timelockMinDelay)},`);
    lines.push(`    adminTransferDelay: ${rec.adminTransferDelay === null ? "null" : String(rec.adminTransferDelay)},`);
    lines.push(`    deployer: ${rec.deployer === null ? "null" : JSON.stringify(rec.deployer)},`);
    lines.push(`    feeCollector: ${rec.feeCollector === null ? "null" : JSON.stringify(rec.feeCollector)},`);
    lines.push("    contracts: {");
    for (const key of CONTRACT_KEYS) {
      const v = rec.contracts[key];
      lines.push(`      ${key}: ${v === null ? "null" : JSON.stringify(v)},`);
    }
    lines.push("    },");
    lines.push(`    roles: ${formatJsonBlock(rec.roles, 4)},`);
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
      ? `sincronizado (bloco=${rec.deployedBlock ?? "null"}, timelock=${rec.contracts.protocolTimelock ? "ok" : "null"}, roles=${rec.roles ? "ok" : "null"}, wallets=${rec.demoWallets ? "W1..W9" : "null"}, proofs=${rec.proofs ? "ok" : "null"}, blocked=${rec.blockedProofs ? "ok" : "null"})`
      : "fallback null";
    console.log(`  - ${rec.networkName} (${rec.chainId}): ${details}`);
  }
}

main();
