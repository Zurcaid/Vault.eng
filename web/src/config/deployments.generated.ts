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
  protocolTimelock: Address | null;
}

export interface GeneratedProtocolRoles {
  admin: Address | null;
  compliance: Address | null;
  issuer: Address | null;
  governance: Address | null;
  attester: Address | null;
  timelock: Address | null;
}

export interface GeneratedProofTxRef {
  txHash: Hash;
  blockNumber: number | null;
  explorerUrl: string | null;
}

export interface GeneratedProofsRecord {
  generatedAt: number;
  proof1P2P: {
    token: Address | null;
    from: Address | null;
    to: Address | null;
    amount: string;
    txHash: Hash | null;
    blockNumber: number | null;
    explorerUrl: string | null;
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
    txHash: Hash | null;
    blockNumber: number | null;
    explorerUrl: string | null;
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
    txHash: Hash | null;
    blockNumber: number | null;
    explorerUrl: string | null;
    createOfferTx: GeneratedProofTxRef | null;
    submitBidTx: GeneratedProofTxRef | null;
    acceptBidTx: GeneratedProofTxRef | null;
  };
  proof4OpenDemo: {
    offerId: number;
    bidId: number;
    seller: Address | null;
    buyer: Address | null;
    baseAmountEurt: string;
    grossPriceUsdt: string;
    txHash: Hash | null;
    blockNumber: number | null;
    explorerUrl: string | null;
    createOfferTx: GeneratedProofTxRef | null;
    submitBidTx: GeneratedProofTxRef | null;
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
  timelockMinDelay: number | null;
  adminTransferDelay: number | null;
  deployer: Address | null;
  feeCollector: Address | null;
  contracts: GeneratedDeploymentAddresses;
  roles: GeneratedProtocolRoles | null;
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
    timelockMinDelay: null,
    adminTransferDelay: null,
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
      protocolTimelock: null,
    },
    roles: null,
    demoWallets: null,
    proofs: null,
    blockedProofs: null,
  },
  [BASE_SEPOLIA_CHAIN_ID]: {
    chainId: BASE_SEPOLIA_CHAIN_ID,
    networkName: "base-sepolia",
    deployedAt: 1796318585,
    deployedBlock: 66983582,
    timelockMinDelay: 15,
    adminTransferDelay: 172800,
    deployer: "0x4089cf9E3a63835646543D17a1B600d14d5Ed61b",
    feeCollector: "0x9A38c2F5B115dFc5d2F1d1e5b43699e4eD218b30",
    contracts: {
      identityRegistry: "0x28148DffaB5C290fA47B264f312dDE425633B335",
      complianceEngine: "0x76D9b562065d28570C305F65708C84211D66d249",
      eurt: "0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554",
      usdt: "0xC7E4E174A063D6C0d17E7B4bEbF81456c3C4a3eA",
      gbpt: "0x3E256F54A0311d2EBF95cD1A0203534da2197AA2",
      secondaryMarket: "0x3bdb6262CEaEb1C30f208946f46168F8C02a5478",
      reserveAttestation: "0x92762Be76fe8D1bf282aB83bd59c7610BAde433f",
      protocolTimelock: "0x7B3CeF6EaDeEb19dea6F9B60fC5B36DfE939BFF9",
    },
    roles: {
      "admin": "0x4089cf9E3a63835646543D17a1B600d14d5Ed61b",
      "compliance": "0xD61484a187562893AaC7De084780F8606b1372b1",
      "issuer": "0x0f1C94f6f9c80ba9C70703E36398F422f71b9153",
      "governance": "0x13EdDf9AD502D6790f0FeA05bB2Be7313c857068",
      "attester": "0x3F6c316cFf5E275D983F92e3DB6D70cc9fd3d404",
      "timelock": "0x7B3CeF6EaDeEb19dea6F9B60fC5B36DfE939BFF9"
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
      "generatedAt": 1796319159,
      "proof1P2P": {
        "token": "0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554",
        "from": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "to": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "amount": "10000000",
        "txHash": "0x08e57abb5c811fd53f282c0ca4b653ca0f942c6a2ac50f51527aa2db268f1206",
        "blockNumber": 66986536,
        "explorerUrl": "https://sepolia.basescan.org/tx/0x08e57abb5c811fd53f282c0ca4b653ca0f942c6a2ac50f51527aa2db268f1206"
      },
      "proof2AuditM1": {
        "token": "0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554",
        "from": "0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1",
        "to": "0x2DCC4dDfb468290CAe3C18Cf878cc5B26c921720",
        "amount": "500000000",
        "primaryCode": 11,
        "failureMask": 3072,
        "failureMaskHex": "0x0C00",
        "maxAllowedAmount": "320000000",
        "txHash": "0x8ba25fcdd1e6c81cc01c4a2174786180c9b867015fd28839e3c848127f53ff35",
        "blockNumber": 66986539,
        "explorerUrl": "https://sepolia.basescan.org/tx/0x8ba25fcdd1e6c81cc01c4a2174786180c9b867015fd28839e3c848127f53ff35"
      },
      "proof3DvP": {
        "offerId": 1,
        "bidId": 1,
        "seller": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "buyer": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "baseAmountEurt": "30000000",
        "grossPriceUsdt": "32340000",
        "sellerNetUsdt": "32178300",
        "platformFeeUsdt": "323400",
        "txHash": "0xa4c2679a9ca5e405d1d1d342a41a2a74cbed509395cf0470ef6edf556c688289",
        "blockNumber": 66986551,
        "explorerUrl": "https://sepolia.basescan.org/tx/0xa4c2679a9ca5e405d1d1d342a41a2a74cbed509395cf0470ef6edf556c688289",
        "createOfferTx": {
          "txHash": "0x03aba2ea4b5ff8a1a821563b152e16788e1fe8440241ad526b8719c2ae3a758b",
          "blockNumber": 66986544,
          "explorerUrl": "https://sepolia.basescan.org/tx/0x03aba2ea4b5ff8a1a821563b152e16788e1fe8440241ad526b8719c2ae3a758b"
        },
        "submitBidTx": {
          "txHash": "0x6191c253524f63ddffb7f6cecd7327f3ea4ff71ba009331ad567bcd1190a6070",
          "blockNumber": 66986549,
          "explorerUrl": "https://sepolia.basescan.org/tx/0x6191c253524f63ddffb7f6cecd7327f3ea4ff71ba009331ad567bcd1190a6070"
        },
        "acceptBidTx": {
          "txHash": "0xa4c2679a9ca5e405d1d1d342a41a2a74cbed509395cf0470ef6edf556c688289",
          "blockNumber": 66986551,
          "explorerUrl": "https://sepolia.basescan.org/tx/0xa4c2679a9ca5e405d1d1d342a41a2a74cbed509395cf0470ef6edf556c688289"
        }
      },
      "proof4OpenDemo": {
        "offerId": 2,
        "bidId": 2,
        "seller": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "buyer": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "baseAmountEurt": "20000000",
        "grossPriceUsdt": "21500000",
        "txHash": "0xf8975792e4b4db8dcddefa1f257fd2e52a413c7e26b03af7e011b10ff2b74497",
        "blockNumber": 66986563,
        "explorerUrl": "https://sepolia.basescan.org/tx/0xf8975792e4b4db8dcddefa1f257fd2e52a413c7e26b03af7e011b10ff2b74497",
        "createOfferTx": {
          "txHash": "0xd312dfc45a7df4c88c199e82cc3aca92506efd2b5c6e82e55a1f1303a8a6b926",
          "blockNumber": 66986558,
          "explorerUrl": "https://sepolia.basescan.org/tx/0xd312dfc45a7df4c88c199e82cc3aca92506efd2b5c6e82e55a1f1303a8a6b926"
        },
        "submitBidTx": {
          "txHash": "0xf8975792e4b4db8dcddefa1f257fd2e52a413c7e26b03af7e011b10ff2b74497",
          "blockNumber": 66986563,
          "explorerUrl": "https://sepolia.basescan.org/tx/0xf8975792e4b4db8dcddefa1f257fd2e52a413c7e26b03af7e011b10ff2b74497"
        }
      }
    },
    blockedProofs: {
      "token": "0x515dBd04e53AAa12b96AE757e2bbE16Bb167e554",
      "proofB1LockupRevert": {
        "from": "0xD59DC7F22b3b101949bcf793BC8C7a094ed610F1",
        "to": "0xd9588961856CD02DA03A415909EAdAc64880b3E7",
        "amount": "10000000",
        "expectedError": "SenderLockupActive",
        "errorSelector": "0x5afcd3c4",
        "status": 0,
        "txHash": "0xc0dae1fa33505188863c24540813427624e262fbf2fd91ab7498ef33a207b0d3",
        "blockNumber": 66986572,
        "gasUsed": 77274,
        "explorerUrl": "https://sepolia.basescan.org/tx/0xc0dae1fa33505188863c24540813427624e262fbf2fd91ab7498ef33a207b0d3"
      },
      "proofB2UnregisteredRevert": {
        "from": "0x563A85E6226BfC773B7f2697834181C871329F9d",
        "to": "0x3dafFD0122Db8F36f09978747dFC0C2c32aA5eD8",
        "amount": "10000000",
        "expectedError": "RecipientNotRegistered",
        "errorSelector": "0x080dc241",
        "status": 0,
        "txHash": "0xa7d104ac39040513111dbeaefd5d31ab37597053809de755c9f972474f82ec68",
        "blockNumber": 66986583,
        "gasUsed": 72220,
        "explorerUrl": "https://sepolia.basescan.org/tx/0xa7d104ac39040513111dbeaefd5d31ab37597053809de755c9f972474f82ec68"
      }
    },
  },
  [ETH_SEPOLIA_CHAIN_ID]: {
    chainId: ETH_SEPOLIA_CHAIN_ID,
    networkName: "sepolia",
    deployedAt: null,
    deployedBlock: null,
    timelockMinDelay: null,
    adminTransferDelay: null,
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
      protocolTimelock: null,
    },
    roles: null,
    demoWallets: null,
    proofs: null,
    blockedProofs: null,
  },
};
