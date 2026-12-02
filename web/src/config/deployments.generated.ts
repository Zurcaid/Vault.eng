// Arquivo gerado automaticamente por scripts/sync-deployments.mjs — NÃO EDITAR MANUALMENTE.
// Fonte: contracts/deployments/<chainId>{,.wallets,.proofs,.blocked-proofs}.json
//        (com fallback null para redes ainda não implantadas ou excluídas via --exclude-local).

import type { Address, Hash } from "viem";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  ETH_SEPOLIA_CHAIN_ID,
  type SupportedChainId,
} from "./chains";

export type DemoWalletId = "W1" | "W2" | "W3" | "W4" | "W5" | "W6" | "W7" | "W8" | "W9";

export type DemoWalletsMap = Readonly<Record<DemoWalletId, Address>>;

export interface GeneratedDeploymentAddresses {
  identityRegistry: Address | null;
  complianceEngine: Address | null;
  eurt: Address | null;
  usdt: Address | null;
  gbpt: Address | null;
  secondaryMarket: Address | null;
  reserveAttestation: Address | null;
}

export interface GeneratedProofsRecord {
  generatedAt: number;
  proof1P2P: {
    token: Address | null;
    from: Address | null;
    to: Address | null;
    amount: string;
  };
  proof2AuditM1: {
    token: Address | null;
    from: Address | null;
    to: Address | null;
    amount: string;
    primaryCode: number;
    failureMask: number;
    failureMaskHex: string;
    maxAllowedAmount: string;
  };
  proof3DvP: {
    offerId: number;
    bidId: number;
    seller: Address | null;
    buyer: Address | null;
    baseAmountEurt: string;
    grossPriceUsdt: string;
    sellerNetUsdt: string;
    platformFeeUsdt: string;
  };
  proof4OpenDemo: {
    offerId: number;
    bidId: number;
    seller: Address | null;
    buyer: Address | null;
    baseAmountEurt: string;
    grossPriceUsdt: string;
  };
}

export interface GeneratedBlockedProofItem {
  from: Address | null;
  to: Address | null;
  amount: string;
  expectedError: string;
  errorSelector: string | null;
  status: number;
  txHash: Hash;
  blockNumber: number;
  gasUsed: number;
  explorerUrl: string | null;
}

export interface GeneratedBlockedProofsRecord {
  token: Address | null;
  proofB1LockupRevert: GeneratedBlockedProofItem;
  proofB2UnregisteredRevert: GeneratedBlockedProofItem;
}

export interface GeneratedDeploymentRecord {
  chainId: SupportedChainId;
  networkName: string;
  deployedAt: number | null;
  deployedBlock: number | null;
  deployer: Address | null;
  feeCollector: Address | null;
  contracts: GeneratedDeploymentAddresses;
  demoWallets: DemoWalletsMap | null;
  proofs: GeneratedProofsRecord | null;
  blockedProofs: GeneratedBlockedProofsRecord | null;
}

export const GENERATED_DEPLOYMENTS: Readonly<
  Record<SupportedChainId, GeneratedDeploymentRecord>
> = {
  [ANVIL_CHAIN_ID]: {
    chainId: ANVIL_CHAIN_ID,
    networkName: "anvil",
    deployedAt: null,
    deployedBlock: null,
    deployer: null,
    feeCollector: null,
    contracts: {
      identityRegistry: null,
      complianceEngine: null,
      eurt: null,
      usdt: null,
      gbpt: null,
      secondaryMarket: null,
      reserveAttestation: null,
    },
    demoWallets: null,
    proofs: null,
    blockedProofs: null,
  },
  [BASE_SEPOLIA_CHAIN_ID]: {
    chainId: BASE_SEPOLIA_CHAIN_ID,
    networkName: "base-sepolia",
    deployedAt: null,
    deployedBlock: null,
    deployer: null,
    feeCollector: null,
    contracts: {
      identityRegistry: null,
      complianceEngine: null,
      eurt: null,
      usdt: null,
      gbpt: null,
      secondaryMarket: null,
      reserveAttestation: null,
    },
    demoWallets: null,
    proofs: null,
    blockedProofs: null,
  },
  [ETH_SEPOLIA_CHAIN_ID]: {
    chainId: ETH_SEPOLIA_CHAIN_ID,
    networkName: "sepolia",
    deployedAt: null,
    deployedBlock: null,
    deployer: null,
    feeCollector: null,
    contracts: {
      identityRegistry: null,
      complianceEngine: null,
      eurt: null,
      usdt: null,
      gbpt: null,
      secondaryMarket: null,
      reserveAttestation: null,
    },
    demoWallets: null,
    proofs: null,
    blockedProofs: null,
  },
};
