import type { Address, Hash } from "viem";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  CHAIN_METADATA,
  ETH_SEPOLIA_CHAIN_ID,
  type SupportedChainId,
} from "./chains";
import {
  GENERATED_DEPLOYMENTS,
  type DemoWalletId,
  type DemoWalletsMap,
  type GeneratedBlockedProofItem,
  type GeneratedBlockedProofsRecord,
  type GeneratedDeploymentAddresses,
  type GeneratedDeploymentRecord,
  type GeneratedProofTxRef,
  type GeneratedProofsRecord,
  type GeneratedProtocolRoles,
} from "./deployments.generated";

export type ProtocolContractAddresses = GeneratedDeploymentAddresses;
export type ProtocolDeploymentRecord = GeneratedDeploymentRecord;
export type ProtocolRolesMap = GeneratedProtocolRoles;
export type {
  DemoWalletId,
  DemoWalletsMap,
  GeneratedBlockedProofItem,
  GeneratedBlockedProofsRecord,
  GeneratedProofTxRef,
  GeneratedProofsRecord,
  GeneratedProtocolRoles,
};

const EMPTY_DEPLOYMENT: ProtocolContractAddresses = {
  identityRegistry: null,
  complianceEngine: null,
  eurt: null,
  usdt: null,
  gbpt: null,
  secondaryMarket: null,
  reserveAttestation: null,
  protocolTimelock: null,
};

/**
 * Registro tipado de endereços dos contratos por chainId.
 * Sincronizado automaticamente via `npm run sync:deployments` a partir de `contracts/deployments/<chainId>.json`.
 */
export const PROTOCOL_CONTRACTS: Readonly<
  Record<SupportedChainId, ProtocolContractAddresses>
> = {
  [ANVIL_CHAIN_ID]: {
    ...EMPTY_DEPLOYMENT,
    ...GENERATED_DEPLOYMENTS[ANVIL_CHAIN_ID].contracts,
  },
  [BASE_SEPOLIA_CHAIN_ID]: {
    ...EMPTY_DEPLOYMENT,
    ...GENERATED_DEPLOYMENTS[BASE_SEPOLIA_CHAIN_ID].contracts,
  },
  [ETH_SEPOLIA_CHAIN_ID]: {
    ...EMPTY_DEPLOYMENT,
    ...GENERATED_DEPLOYMENTS[ETH_SEPOLIA_CHAIN_ID].contracts,
  },
};

export function getDeploymentForChain(
  chainId: SupportedChainId,
): ProtocolDeploymentRecord {
  return GENERATED_DEPLOYMENTS[chainId];
}

export function getDeployedBlockForChain(
  chainId: SupportedChainId,
): bigint | null {
  const block = GENERATED_DEPLOYMENTS[chainId].deployedBlock;
  return block === null ? null : BigInt(block);
}

export function getDemoWalletsForChain(
  chainId: SupportedChainId,
): DemoWalletsMap | null {
  return GENERATED_DEPLOYMENTS[chainId].demoWallets;
}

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
