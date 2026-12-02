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
    deployedAt: 1796243286,
    deployedBlock: 66607089,
    deployer: "0x4089cf9E3a63835646543D17a1B600d14d5Ed61b",
    feeCollector: "0xD61484a187562893AaC7De084780F8606b1372b1",
    contracts: {
      identityRegistry: "0x0A6334BEd432aBA85F5451c4B4626a45825d30Cd",
      complianceEngine: "0x51bb9DBcBa69DC47CcB5ceB86b0b2AF53858e9Ac",
      eurt: "0x20829E13B2b589413A92E312f8C92D3713623e0b",
      usdt: "0xbB0F74251adB44a0106AD8a988C2aeec056f8406",
      gbpt: "0x6504adF5F472b9d12DbAEd03f54C0EaBCa747d0f",
      secondaryMarket: "0x394387B3F4732d64602BF8e0DA257f950476e61c",
      reserveAttestation: "0x8cAa4ab7861D4Eb6DdbC2d789d90227718db3FC8",
    },
    demoWallets: {
      "W1": "0x563A85E6226BfC773B7f2697834181C871329F9d",
      "W2": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
      "W3": "0x3dafFD0122Db8F36f09978747dFC0C2c32aA5eD8",
      "W4": "0xceA2DE9077e477E00ccf4EA3614259070938DaC6",
      "W5": "0xd2DA657F1bA6B8cFA2B1f90B8C5D2E3035270b96",
      "W6": "0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1",
      "W7": "0xE25Da30472daeD1dbb4386BBcD85ED686C3a13a5",
      "W8": "0x2DCC4dDfb468290CAe3C18Cf878cc5B26c921720",
      "W9": "0x53A69eaBcbc18725C7209D80B387ecb252e5E044"
    },
    proofs: {
      "generatedAt": 1796243721,
      "proof1P2P": {
        "token": "0x20829E13B2b589413A92E312f8C92D3713623e0b",
        "from": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "to": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "amount": "10000000"
      },
      "proof2AuditM1": {
        "token": "0x20829E13B2b589413A92E312f8C92D3713623e0b",
        "from": "0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1",
        "to": "0x2DCC4dDfb468290CAe3C18Cf878cc5B26c921720",
        "amount": "500000000",
        "primaryCode": 11,
        "failureMask": 3072,
        "failureMaskHex": "0x0C00",
        "maxAllowedAmount": "320000000"
      },
      "proof3DvP": {
        "offerId": 1,
        "bidId": 1,
        "seller": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "buyer": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "baseAmountEurt": "30000000",
        "grossPriceUsdt": "32340000",
        "sellerNetUsdt": "32178300",
        "platformFeeUsdt": "323400"
      },
      "proof4OpenDemo": {
        "offerId": 2,
        "bidId": 2,
        "seller": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "buyer": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "baseAmountEurt": "20000000",
        "grossPriceUsdt": "21500000"
      }
    },
    blockedProofs: {
      "token": "0x20829E13B2b589413A92E312f8C92D3713623e0b",
      "proofB1LockupRevert": {
        "from": "0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1",
        "to": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "amount": "10000000",
        "expectedError": "SenderLockupActive",
        "errorSelector": "0x5afcd3c4",
        "status": 0,
        "txHash": "0x2009d71c2eac6040a027ef7366199bdeedc6036d1d887f15004cdd528f0b10a0",
        "blockNumber": 66608949,
        "gasUsed": 77118,
        "explorerUrl": "https://sepolia.basescan.org/tx/0x2009d71c2eac6040a027ef7366199bdeedc6036d1d887f15004cdd528f0b10a0"
      },
      "proofB2UnregisteredRevert": {
        "from": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "to": "0x3dafFD0122Db8F36f09978747dFC0C2c32aA5eD8",
        "amount": "10000000",
        "expectedError": "RecipientNotRegistered",
        "errorSelector": "0x080dc241",
        "status": 0,
        "txHash": "0x5b4932b215fb04548e95736cd0518f3495c643f7ba3f3658da430515aa1b9ae7",
        "blockNumber": 66608966,
        "gasUsed": 72064,
        "explorerUrl": "https://sepolia.basescan.org/tx/0x5b4932b215fb04548e95736cd0518f3495c643f7ba3f3658da430515aa1b9ae7"
      }
    },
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
