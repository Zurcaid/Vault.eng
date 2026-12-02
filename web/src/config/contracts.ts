import type { Address, Hash } from "viem";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  CHAIN_METADATA,
  ETH_SEPOLIA_CHAIN_ID,
  type SupportedChainId,
} from "./chains";

export interface ProtocolContractAddresses {
  identityRegistry: Address | null;
  complianceEngine: Address | null;
  eurt: Address | null;
  usdt: Address | null;
  gbpt: Address | null;
  secondaryMarket: Address | null;
  reserveAttestation: Address | null;
}

const EMPTY_DEPLOYMENT: ProtocolContractAddresses = {
  identityRegistry: null,
  complianceEngine: null,
  eurt: null,
  usdt: null,
  gbpt: null,
  secondaryMarket: null,
  reserveAttestation: null,
};

/**
 * Registro tipado de endereços dos contratos por chainId.
 * Preenchido automaticamente após o deploy das Fases 3–6 (Anvil, Base Sepolia e Ethereum Sepolia).
 */
export const PROTOCOL_CONTRACTS: Readonly<
  Record<SupportedChainId, ProtocolContractAddresses>
> = {
  [ANVIL_CHAIN_ID]: { ...EMPTY_DEPLOYMENT },
  [BASE_SEPOLIA_CHAIN_ID]: { ...EMPTY_DEPLOYMENT },
  [ETH_SEPOLIA_CHAIN_ID]: { ...EMPTY_DEPLOYMENT },
};

export function getContractsForChain(
  chainId: SupportedChainId,
): ProtocolContractAddresses {
  return PROTOCOL_CONTRACTS[chainId];
}

export function isCoreProtocolDeployed(chainId: SupportedChainId): boolean {
  const c = PROTOCOL_CONTRACTS[chainId];
  return Boolean(
    c.identityRegistry &&
      c.complianceEngine &&
      c.eurt &&
      c.usdt &&
      c.secondaryMarket,
  );
}

/**
 * Retorna a URL direta da transação no explorador oficial da rede
 * (Basescan Sepolia para 84532, Etherscan Sepolia para 11155111, `null` para Anvil local).
 */
export function getExplorerTxUrl(
  chainId: SupportedChainId,
  txHash: Hash | string,
): string | null {
  const base = CHAIN_METADATA[chainId].explorerBaseUrl;
  if (!base) return null;
  return `${base}/tx/${txHash}`;
}

/**
 * Retorna a URL direta de um endereço/contrato no explorador oficial da rede.
 */
export function getExplorerAddressUrl(
  chainId: SupportedChainId,
  address: Address | string,
): string | null {
  const base = CHAIN_METADATA[chainId].explorerBaseUrl;
  if (!base) return null;
  return `${base}/address/${address}`;
}
