import { anvil, baseSepolia, sepolia, type Chain } from "viem/chains";

export const BASE_SEPOLIA_CHAIN_ID = baseSepolia.id; // 84532
export const ETH_SEPOLIA_CHAIN_ID = sepolia.id; // 11155111
export const ANVIL_CHAIN_ID = anvil.id; // 31337

export type SupportedChainId =
  | typeof BASE_SEPOLIA_CHAIN_ID
  | typeof ETH_SEPOLIA_CHAIN_ID
  | typeof ANVIL_CHAIN_ID;

export const DEFAULT_RPC_URLS: Readonly<Record<SupportedChainId, string>> = {
  [BASE_SEPOLIA_CHAIN_ID]: "https://base-sepolia-rpc.publicnode.com",
  [ETH_SEPOLIA_CHAIN_ID]: "https://ethereum-sepolia-rpc.publicnode.com",
  [ANVIL_CHAIN_ID]: "http://127.0.0.1:8545",
};

export const FALLBACK_RPC_URLS: Readonly<Record<SupportedChainId, readonly string[]>> = {
  [BASE_SEPOLIA_CHAIN_ID]: [
    "https://base-sepolia-rpc.publicnode.com",
    "https://sepolia.base.org",
  ],
  [ETH_SEPOLIA_CHAIN_ID]: [
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://rpc.sepolia.org",
  ],
  [ANVIL_CHAIN_ID]: ["http://127.0.0.1:8545"],
};

export function isAnvilEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ENABLE_ANVIL === "true";
}

export function getRpcUrlForChain(chainId: SupportedChainId): string {
  if (chainId === BASE_SEPOLIA_CHAIN_ID) {
    return (
      process.env.NEXT_PUBLIC_BASE_SEPOLIA_RPC_URL?.trim() ||
      DEFAULT_RPC_URLS[BASE_SEPOLIA_CHAIN_ID]
    );
  }
  if (chainId === ETH_SEPOLIA_CHAIN_ID) {
    return (
      process.env.NEXT_PUBLIC_ETH_SEPOLIA_RPC_URL?.trim() ||
      DEFAULT_RPC_URLS[ETH_SEPOLIA_CHAIN_ID]
    );
  }
  return DEFAULT_RPC_URLS[ANVIL_CHAIN_ID];
}

export function getRpcUrlsForChain(chainId: SupportedChainId): string[] {
  const primary = getRpcUrlForChain(chainId);
  const urls: string[] = [primary];
  for (const candidate of FALLBACK_RPC_URLS[chainId]) {
    if (!urls.includes(candidate)) {
      urls.push(candidate);
    }
  }
  return urls;
}

export const SUPPORTED_CHAINS: readonly [Chain, ...Chain[]] = isAnvilEnabled()
  ? [baseSepolia, sepolia, anvil]
  : [baseSepolia, sepolia];

export function getDefaultChainId(): SupportedChainId {
  const raw = Number(process.env.NEXT_PUBLIC_DEFAULT_CHAIN_ID ?? BASE_SEPOLIA_CHAIN_ID);
  if (raw === ETH_SEPOLIA_CHAIN_ID) {
    return ETH_SEPOLIA_CHAIN_ID;
  }
  if (raw === ANVIL_CHAIN_ID && isAnvilEnabled()) {
    return ANVIL_CHAIN_ID;
  }
  return BASE_SEPOLIA_CHAIN_ID;
}

export interface ChainMeta {
  id: SupportedChainId;
  name: string;
  shortLabel: string;
  tierBadge: string;
  explorerBaseUrl: string | null;
  explorerName: string | null;
  description: string;
}

export const CHAIN_METADATA: Readonly<Record<SupportedChainId, ChainMeta>> = {
  [BASE_SEPOLIA_CHAIN_ID]: {
    id: BASE_SEPOLIA_CHAIN_ID,
    name: "Base Sepolia",
    shortLabel: "Base Sepolia — L2",
    tierBadge: "L2 Principal",
    explorerBaseUrl: "https://sepolia.basescan.org",
    explorerName: "Basescan Sepolia",
    description:
      "Rede principal de produção/demo (gás em frações de centavo e confirmação ~2s).",
  },
  [ETH_SEPOLIA_CHAIN_ID]: {
    id: ETH_SEPOLIA_CHAIN_ID,
    name: "Ethereum Sepolia",
    shortLabel: "Ethereum Sepolia — L1",
    tierBadge: "L1 Reserva",
    explorerBaseUrl: "https://sepolia.etherscan.io",
    explorerName: "Etherscan Sepolia",
    description: "Rede secundária 100% compatível com EVM para contingência.",
  },
  [ANVIL_CHAIN_ID]: {
    id: ANVIL_CHAIN_ID,
    name: "Anvil Local",
    shortLabel: "Anvil Local",
    tierBadge: "Dev Local",
    explorerBaseUrl: null,
    explorerName: null,
    description: "Nó Foundry local determinístico (chainId 31337) para testes rápidos.",
  },
};

export function isSupportedChainId(chainId: number | undefined): chainId is SupportedChainId {
  if (chainId === undefined) return false;
  return SUPPORTED_CHAINS.some((c) => c.id === chainId);
}
