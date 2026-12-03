import type { Address, Hash, Hex } from "viem";
import type { DemoWalletId, DemoWalletsMap } from "@/config/contracts";
import type { TranslatedFailureItem } from "@rwa/shared";
import { shortenAddress } from "./format";

export type RegulatedTokenSymbol = "EURt" | "USDt" | "GBPt";

export interface RegulatedTokenMeta {
  symbol: RegulatedTokenSymbol;
  name: string;
  contractKey: "eurt" | "usdt" | "gbpt";
  accentBg: string;
  accentText: string;
}

export const REGULATED_TOKENS: readonly RegulatedTokenMeta[] = [
  {
    symbol: "EURt",
    name: "Euro Tokenizado Fictício",
    contractKey: "eurt",
    accentBg: "bg-gold-soft",
    accentText: "text-gold",
  },
  {
    symbol: "USDt",
    name: "Dólar Tokenizado Fictício",
    contractKey: "usdt",
    accentBg: "bg-success-soft",
    accentText: "text-success-text",
  },
  {
    symbol: "GBPt",
    name: "Libra Tokenizada Fictícia",
    contractKey: "gbpt",
    accentBg: "bg-bronze-soft",
    accentText: "text-bronze",
  },
] as const;

export type SandboxPersonaId = DemoWalletId | "ADMIN";

export interface DemoPersonaMeta {
  id: SandboxPersonaId;
  shortName: string;
  role: string;
  seedProfile: string;
  defaultJurisdiction: number;
}

/**
 * Apelidos sintéticos puramente off-chain (Zero PII on-chain / LGPD).
 * Nenhuma informação pessoal é gravada na blockchain — apenas endereços EVM e códigos ISO numéricos.
 */
export const DEMO_PERSONA_CATALOG: readonly DemoPersonaMeta[] = [
  {
    id: "W1",
    shortName: "W1 · Investidor (BR)",
    role: "Investidor Aprovado · Brasil (ISO 76)",
    seedProfile: "Aprovada · 500 EURt · 1.000 USDt · 500 GBPt",
    defaultJurisdiction: 76,
  },
  {
    id: "W2",
    shortName: "W2 · Contraparte (PT)",
    role: "Investidor Aprovado · Portugal (ISO 620)",
    seedProfile: "Aprovada · 100 EURt · 2.000 USDt · 500 GBPt",
    defaultJurisdiction: 620,
  },
  {
    id: "W3",
    shortName: "W3 · Não Cadastrada",
    role: "Carteira sem KYC (Status NONE)",
    seedProfile: "Não cadastrada · 0 saldo",
    defaultJurisdiction: 76,
  },
  {
    id: "W4",
    shortName: "W4 · Revogada",
    role: "Carteira Revogada (Status REVOKED)",
    seedProfile: "Revogada por compliance · 100 EURt",
    defaultJurisdiction: 76,
  },
  {
    id: "W5",
    shortName: "W5 · KYC Expirado (DE)",
    role: "Expiração Automática de KYC · Alemanha (ISO 276)",
    seedProfile: "KYC expirado · 100 EURt",
    defaultJurisdiction: 276,
  },
  {
    id: "W6",
    shortName: "W6 · Em Carência",
    role: "Período de Carência Ativo (12d 4h) · Brasil (ISO 76)",
    seedProfile: "Lockup ativo · 200 EURt",
    defaultJurisdiction: 76,
  },
  {
    id: "W7",
    shortName: "W7 · Jurisdição 999",
    role: "Jurisdição Restrita (ISO 999)",
    seedProfile: "Jurisdição bloqueada · 100 EURt",
    defaultJurisdiction: 999,
  },
  {
    id: "W8",
    shortName: "W8 · Concentração (1.680)",
    role: "Próxima do Teto 20% (margem 320 EURt) · Brasil (ISO 76)",
    seedProfile: "1.680 EURt (16,8% do supply)",
    defaultJurisdiction: 76,
  },
  {
    id: "W9",
    shortName: "W9 · Multi-Falha",
    role: "KYC Expirado + Jurisdição 999 + Carência",
    seedProfile: "Múltiplas pendências simultâneas · 50 EURt",
    defaultJurisdiction: 999,
  },
  {
    id: "ADMIN",
    shortName: "Admin / Compliance",
    role: "Papéis COMPLIANCE_ROLE e GOVERNANCE_ROLE",
    seedProfile: "Gestão de identidades, jurisdições e pausa",
    defaultJurisdiction: 76,
  },
] as const;

export const DEMO_WALLET_IDS: readonly DemoWalletId[] = [
  "W1",
  "W2",
  "W3",
  "W4",
  "W5",
  "W6",
  "W7",
  "W8",
  "W9",
] as const;

export type ExecutionMode = "sandbox" | "wallet" | "readonly";

export interface SandboxPersonaInfo {
  id: SandboxPersonaId;
  label: string;
  role: string;
  address: Address;
}

export interface SandboxStatusResponse {
  enabled: boolean;
  allowedChains: number[];
  personasByChain: Record<number, SandboxPersonaInfo[]>;
}

export interface ScheduledGovernanceOpPayload {
  operationId: Hash;
  target: Address;
  data: Hex;
  salt: Hash;
  minDelay: number;
  readyAt: number;
  summary: string;
  token?: RegulatedTokenSymbol;
  scheduleTxHash?: Hash | null;
}

export interface SandboxExecuteResponse {
  ok: boolean;
  txHash: Hash | null;
  receiptStatus: "success" | "reverted" | "error";
  explorerUrl: string | null;
  decodedError: TranslatedFailureItem | null;
  errorName?: string | null;
  message: string;
  approvalTxHash?: Hash | null;
  signerRole?: string;
  governanceOp?: ScheduledGovernanceOpPayload | null;
}

export async function callSandboxExecute(
  payload: Record<string, unknown>,
): Promise<SandboxExecuteResponse> {
  const res = await fetch("/api/sandbox/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const text = await res.text();
  try {
    const data = JSON.parse(text) as SandboxExecuteResponse;
    if (data && typeof data === "object" && "ok" in data) {
      return data;
    }
  } catch {
    // Resposta não-JSON (ex.: 502/504 do provedor)
  }

  return {
    ok: false,
    txHash: null,
    receiptStatus: "error",
    explorerUrl: null,
    decodedError: null,
    message:
      res.status >= 500
        ? `O servidor Sandbox retornou erro temporário (HTTP ${res.status}). Tente novamente em alguns segundos.`
        : `Resposta inesperada do servidor Sandbox (HTTP ${res.status}).`,
  };
}

export function formatPersonaRole(
  role: string,
  advancedData: boolean,
): string {
  if (advancedData) return role;
  return role
    .replace(/\s*\(ISO\s*\d+\)/gi, "")
    .replace(/\s*\(Status\s+[A-Z_]+\)/gi, "")
    .replace(/Papéis COMPLIANCE_ROLE e GOVERNANCE_ROLE/i, "Gestão de compliance, governança e reservas")
    .trim();
}

export function resolveWalletDisplay(
  address: string | null | undefined,
  demoWallets: DemoWalletsMap | null,
  extra?: {
    deployer?: Address | null;
    feeCollector?: Address | null;
    secondaryMarket?: Address | null;
  },
): { tag: string | null; short: string } {
  if (!address) return { tag: null, short: "—" };
  const lower = address.toLowerCase();

  if (demoWallets) {
    for (const id of DEMO_WALLET_IDS) {
      if (demoWallets[id]?.toLowerCase() === lower) {
        return { tag: id, short: shortenAddress(address) };
      }
    }
  }

  if (extra?.secondaryMarket && extra.secondaryMarket.toLowerCase() === lower) {
    return { tag: "SecondaryMarket", short: shortenAddress(address) };
  }
  if (extra?.feeCollector && extra.feeCollector.toLowerCase() === lower) {
    return { tag: "FeeCollector", short: shortenAddress(address) };
  }
  if (extra?.deployer && extra.deployer.toLowerCase() === lower) {
    return { tag: "Admin/Tesouraria", short: shortenAddress(address) };
  }

  return { tag: null, short: shortenAddress(address) };
}
