"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  keccak256,
  parseAbiItem,
  stringToHex,
  zeroAddress,
  type Address,
  type Hash,
} from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import {
  COMPLIANCE_ERROR_CATALOG,
  decodeFailureMask,
  formatBpsPercentPtBr,
  formatJurisdictionLabel,
  toHexMask,
} from "@rwa/shared";
import {
  ComplianceEngineAbi,
  RegulatedTokenAbi,
  ReserveAttestationAbi,
  SecondaryMarketAbi,
} from "@/abi";
import {
  getContractsForChain,
  getDemoWalletsForChain,
  getDeployedBlockForChain,
  getDeploymentForChain,
  getExplorerAddressUrl,
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import { fetchLogsPaginated } from "@/lib/eventLogs";
import {
  formatTimestampPtBr,
  formatTokenAmount,
  shortenAddress,
  shortenHash,
} from "@/lib/format";
import {
  REGULATED_TOKENS,
  callSandboxExecute,
  resolveWalletDisplay,
  type RegulatedTokenSymbol,
} from "@/lib/protocol";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

const EV_TRANSFER_ATTEMPT_BLOCKED = parseAbiItem(
  "event TransferAttemptBlocked(address indexed caller, address indexed from, address indexed to, uint256 amount, uint8 primaryCode, uint16 failureMask, uint64 timestamp)",
);
const EV_OFFER_SETTLED = parseAbiItem(
  "event OfferSettled(uint256 indexed offerId, uint256 indexed bidId, address indexed seller, address buyer, uint256 baseAmount, uint256 grossPrice, uint256 sellerFee, uint256 buyerFee, uint64 timestamp)",
);
const EV_IDENTITY_REVOKED = parseAbiItem(
  "event IdentityRevoked(address indexed wallet, string reason, address indexed revokedBy, uint64 timestamp)",
);
const EV_IDENTITY_UPDATED = parseAbiItem(
  "event IdentityUpdated(address indexed wallet, uint8 status, uint16 jurisdiction, uint64 lockupUntil, uint64 kycExpiresAt, address indexed updatedBy, uint64 timestamp)",
);
const EV_ENGINE_UPGRADED = parseAbiItem(
  "event ComplianceEngineUpgraded(uint256 indexed version, address indexed oldEngine, address indexed newEngine, string reason, address updatedBy, uint64 timestamp)",
);
const EV_RESERVE_ATTESTED = parseAbiItem(
  "event ReserveAttested(address indexed token, uint256 attestedReserve, uint64 validUntil, address indexed auditor, bytes32 reportHash, uint64 timestamp)",
);
const EV_AUTO_PAUSE_TRIGGERED = parseAbiItem(
  "event AutoPauseTriggered(address indexed token, uint8 indexed reason, uint256 currentSupply, uint256 attestedReserve, uint64 validUntil, address indexed triggeredBy, uint64 timestamp)",
);

const ATTESTER_ROLE = keccak256(stringToHex("ATTESTER_ROLE"));
const GOVERNANCE_ROLE = keccak256(stringToHex("GOVERNANCE_ROLE"));
const RESERVE_VALIDITY_SECONDS = 30n * 86_400n;

const AUTO_PAUSE_REASON_LABELS: Readonly<Record<number, string>> = {
  0: "Saudável (NONE)",
  1: "Déficit de Lastro (RESERVE_DEFICIT)",
  2: "Atestação Expirada (ATTESTATION_EXPIRED)",
  3: "Sem Atestação (NO_ATTESTATION)",
};

type ReservePreset = "HEALTHY_100" | "HEALTHY_120" | "DEFICIT_95";

interface TimelineEventItem {
  id: string;
  blockNumber: bigint;
  logIndex: number;
  txHash: Hash;
  timestamp: bigint;
  category:
    | "BLOCK"
    | "SETTLEMENT"
    | "REVOCATION"
    | "IDENTITY"
    | "UPGRADE"
    | "RESERVE"
    | "AUTOPAUSE";
  badge: string;
  badgeCls: string;
  title: string;
  detail: string;
}

const MAX_SAFE_COVERAGE_BPS = 99_999_900n; // Teto seguro: 999.999,00% (evita Infinity em entradas extremas — AUD8-03)

function formatCoveragePctPtBr(attestedReserve: bigint, currentSupply: bigint): {
  pctNumber: number;
  label: string;
} {
  if (currentSupply === 0n) {
    const pct = attestedReserve > 0n ? 100 : 0;
    return {
      pctNumber: pct,
      label: `${pct.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`,
    };
  }
  const rawBps = (attestedReserve * 10_000n) / currentSupply;
  const cappedBps = rawBps > MAX_SAFE_COVERAGE_BPS ? MAX_SAFE_COVERAGE_BPS : rawBps;
  const pct = Number(cappedBps) / 100;
  return {
    pctNumber: pct,
    label: `${pct.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`,
  };
}

export function AuditAndProofsTab({
  chainId,
  executionMode,
  sandboxEnabledForChain,
  sandboxPersona,
  connectedAddress,
  walletChainId,
  refreshNonce,
  onRefreshGlobal,
}: TabCommonProps) {
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const deployment = getDeploymentForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const deployedBlock = getDeployedBlockForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [selectedToken, setSelectedToken] = useState<RegulatedTokenSymbol>("EURt");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    setFeedback(null);
  }, [chainId, executionMode, selectedToken]);

  const selectedTokenMeta =
    REGULATED_TOKENS.find((t) => t.symbol === selectedToken) ?? REGULATED_TOKENS[0];
  const selectedTokenAddress = contracts[selectedTokenMeta.contractKey];

  const resolveTokenSymbolByAddress = (addr: Address): string => {
    const lower = addr.toLowerCase();
    if (contracts.eurt?.toLowerCase() === lower) return "EURt";
    if (contracts.usdt?.toLowerCase() === lower) return "USDt";
    if (contracts.gbpt?.toLowerCase() === lower) return "GBPt";
    return shortenAddress(addr);
  };

  // 1. Leitura de Governança e Saúde de Lastro (getReserveHealth + getLatestAttestation)
  const governanceQuery = useQuery({
    queryKey: [
      "audit-governance-reserve",
      chainId,
      selectedToken,
      connectedAddress ?? "none",
      refreshNonce,
    ],
    enabled: Boolean(
      isDeployed &&
        publicClient &&
        contracts.eurt &&
        selectedTokenAddress &&
        contracts.complianceEngine &&
        contracts.secondaryMarket,
    ),
    refetchInterval: 15_000,
    queryFn: async () => {
      if (
        !publicClient ||
        !contracts.eurt ||
        !selectedTokenAddress ||
        !contracts.complianceEngine ||
        !contracts.secondaryMarket
      ) {
        return null;
      }

      const [
        engineVersion,
        tokenReserveAttestationAddr,
        eurtTotalSupply,
        maxConcentrationBps,
        feeConfig,
      ] = await Promise.all([
        publicClient.readContract({
          address: contracts.eurt,
          abi: RegulatedTokenAbi,
          functionName: "engineVersion",
        }),
        publicClient.readContract({
          address: selectedTokenAddress,
          abi: RegulatedTokenAbi,
          functionName: "reserveAttestation",
        }),
        publicClient.readContract({
          address: contracts.eurt,
          abi: RegulatedTokenAbi,
          functionName: "totalSupply",
        }),
        publicClient.readContract({
          address: contracts.complianceEngine,
          abi: ComplianceEngineAbi,
          functionName: "maxConcentrationBps",
        }),
        publicClient.readContract({
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "getFeeConfig",
        }),
      ]);

      const activeReserveAddr =
        tokenReserveAttestationAddr &&
        tokenReserveAttestationAddr.toLowerCase() !== zeroAddress
          ? tokenReserveAttestationAddr
          : contracts.reserveAttestation;

      let reserveDetails: {
        healthy: boolean;
        reason: number;
        currentSupply: bigint;
        attestedReserve: bigint;
        attestedAt: bigint;
        validUntil: bigint;
        tokenPaused: boolean;
        autoPauseEnabled: boolean;
        reportCount: bigint;
        auditor: Address;
        reportHash: Hash;
        walletIsAttester: boolean;
        walletIsGovernance: boolean;
      } | null = null;

      if (activeReserveAddr && activeReserveAddr.toLowerCase() !== zeroAddress) {
        try {
          const [health, report, autoPause, count, walletIsAttester, walletIsGovernance] =
            await Promise.all([
              publicClient.readContract({
                address: activeReserveAddr,
                abi: ReserveAttestationAbi,
                functionName: "getReserveHealth",
                args: [selectedTokenAddress],
              }),
              publicClient.readContract({
                address: activeReserveAddr,
                abi: ReserveAttestationAbi,
                functionName: "getLatestAttestation",
                args: [selectedTokenAddress],
              }),
              publicClient.readContract({
                address: activeReserveAddr,
                abi: ReserveAttestationAbi,
                functionName: "autoPauseEnabled",
                args: [selectedTokenAddress],
              }),
              publicClient.readContract({
                address: activeReserveAddr,
                abi: ReserveAttestationAbi,
                functionName: "reportCount",
                args: [selectedTokenAddress],
              }),
              connectedAddress
                ? publicClient.readContract({
                    address: activeReserveAddr,
                    abi: ReserveAttestationAbi,
                    functionName: "hasRole",
                    args: [ATTESTER_ROLE, connectedAddress],
                  })
                : Promise.resolve(false),
              connectedAddress
                ? publicClient.readContract({
                    address: selectedTokenAddress,
                    abi: RegulatedTokenAbi,
                    functionName: "hasRole",
                    args: [GOVERNANCE_ROLE, connectedAddress],
                  })
                : Promise.resolve(false),
            ]);

          reserveDetails = {
            healthy: health[0],
            reason: Number(health[1]),
            currentSupply: health[2],
            attestedReserve: health[3],
            validUntil: health[4],
            tokenPaused: health[5],
            attestedAt: report.attestedAt,
            auditor: report.auditor,
            reportHash: report.reportHash,
            autoPauseEnabled: autoPause,
            reportCount: count,
            walletIsAttester,
            walletIsGovernance,
          };
        } catch {
          reserveDetails = null;
        }
      }

      return {
        engineVersion,
        reserveAttestationAddr: activeReserveAddr,
        eurtTotalSupply,
        maxConcentrationBps,
        feeConfig: {
          sellerFeeBps: feeConfig[0],
          buyerFeeBps: feeConfig[1],
          primaryFeeBps: feeConfig[2],
          feeCollector: feeConfig[3],
        },
        reserveDetails,
      };
    },
  });

  // 2. Feed de Eventos On-Chain via fetchLogsPaginated (2 lotes sequenciais — AUD7-05)
  const eventsQuery = useQuery({
    queryKey: ["audit-events-feed", chainId, refreshNonce],
    enabled: Boolean(
      isDeployed &&
        publicClient &&
        contracts.complianceEngine &&
        contracts.secondaryMarket &&
        contracts.identityRegistry &&
        contracts.eurt,
    ),
    staleTime: 15_000,
    queryFn: async () => {
      if (
        !publicClient ||
        !contracts.complianceEngine ||
        !contracts.secondaryMarket ||
        !contracts.identityRegistry ||
        !contracts.eurt
      ) {
        return null;
      }

      const toBlock = await publicClient.getBlockNumber();
      const reserveAddr = contracts.reserveAttestation;

      const emptyLogs = {
        logs: [] as never[],
        scannedFromBlock: deployedBlock ?? toBlock,
        scannedToBlock: toBlock,
        warning: null as string | null,
      };

      // Lote 1 sequencial (inclui AutoPauseTriggered mantendo 2 lotes no total — AUD7-05)
      const [blockedRes, settledRes, upgradedRes, autoPauseRes] = await Promise.all([
        fetchLogsPaginated({
          client: publicClient,
          address: contracts.complianceEngine,
          event: EV_TRANSFER_ATTEMPT_BLOCKED,
          fromBlock: deployedBlock,
          toBlock,
          chunkSize: 5_000n,
          maxChunks: 6,
        }),
        fetchLogsPaginated({
          client: publicClient,
          address: contracts.secondaryMarket,
          event: EV_OFFER_SETTLED,
          fromBlock: deployedBlock,
          toBlock,
          chunkSize: 5_000n,
          maxChunks: 6,
        }),
        fetchLogsPaginated({
          client: publicClient,
          address: contracts.eurt,
          event: EV_ENGINE_UPGRADED,
          fromBlock: deployedBlock,
          toBlock,
          chunkSize: 5_000n,
          maxChunks: 6,
        }),
        reserveAddr
          ? fetchLogsPaginated({
              client: publicClient,
              address: reserveAddr,
              event: EV_AUTO_PAUSE_TRIGGERED,
              fromBlock: deployedBlock,
              toBlock,
              chunkSize: 5_000n,
              maxChunks: 6,
            })
          : Promise.resolve(emptyLogs),
      ]);

      // Lote 2 sequencial (inclui ReserveAttested)
      const [revokedRes, updatedRes, reserveAttestedRes] = await Promise.all([
        fetchLogsPaginated({
          client: publicClient,
          address: contracts.identityRegistry,
          event: EV_IDENTITY_REVOKED,
          fromBlock: deployedBlock,
          toBlock,
          chunkSize: 5_000n,
          maxChunks: 6,
        }),
        fetchLogsPaginated({
          client: publicClient,
          address: contracts.identityRegistry,
          event: EV_IDENTITY_UPDATED,
          fromBlock: deployedBlock,
          toBlock,
          chunkSize: 5_000n,
          maxChunks: 6,
        }),
        reserveAddr
          ? fetchLogsPaginated({
              client: publicClient,
              address: reserveAddr,
              event: EV_RESERVE_ATTESTED,
              fromBlock: deployedBlock,
              toBlock,
              chunkSize: 5_000n,
              maxChunks: 6,
            })
          : Promise.resolve(emptyLogs),
      ]);

      const fmtAddr = (addr: Address) => {
        const d = resolveWalletDisplay(addr, demoWallets, {
          deployer: deployment.deployer,
          feeCollector: deployment.feeCollector,
          secondaryMarket: contracts.secondaryMarket,
        });
        return d.tag ? `${d.tag} (${d.short})` : d.short;
      };

      const items: TimelineEventItem[] = [];

      for (const log of autoPauseRes.logs) {
        const sym = resolveTokenSymbolByAddress(log.args.token);
        const reasonNum = Number(log.args.reason);
        const reasonLabel =
          AUTO_PAUSE_REASON_LABELS[reasonNum] ?? `Código #${reasonNum}`;
        items.push({
          id: `autopause-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "AUTOPAUSE",
          badge: `AutoPauseTriggered · ${sym}`,
          badgeCls: "vault-btn-danger",
          title: `Pausa automática acionada em ${sym} (${reasonLabel})`,
          detail: `Oferta: ${formatTokenAmount(log.args.currentSupply)} ${sym} · Lastro: ${formatTokenAmount(log.args.attestedReserve)} ${sym} · Disparado por: ${fmtAddr(log.args.triggeredBy)}`,
        });
      }

      for (const log of reserveAttestedRes.logs) {
        const sym = resolveTokenSymbolByAddress(log.args.token);
        items.push({
          id: `reserve-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "RESERVE",
          badge: `ReserveAttested · ${sym}`,
          badgeCls: "bg-bronze-soft text-bronze border border-bronze-border",
          title: `Atestação de lastro publicada para ${sym}: ${formatTokenAmount(log.args.attestedReserve)} ${sym}`,
          detail: `Validade até ${formatTimestampPtBr(log.args.validUntil)} · Hash: ${shortenHash(log.args.reportHash)} · Auditor: ${fmtAddr(log.args.auditor)}`,
        });
      }

      for (const log of blockedRes.logs) {
        const mask = Number(log.args.failureMask);
        const codes = decodeFailureMask(mask);
        const reasons = codes
          .map((c) => COMPLIANCE_ERROR_CATALOG[c]?.titlePtBr ?? `#${c}`)
          .join(" + ");
        items.push({
          id: `blocked-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "BLOCK",
          badge: `TransferAttemptBlocked · ${toHexMask(mask)}`,
          badgeCls: "bg-danger-soft text-danger-text border border-danger-border",
          title: `Tentativa bloqueada registrada: ${fmtAddr(log.args.from)} → ${fmtAddr(log.args.to)}`,
          detail: `Valor: ${formatTokenAmount(log.args.amount)} · Regras violadas: ${reasons || `Código #${log.args.primaryCode}`}`,
        });
      }

      for (const log of settledRes.logs) {
        items.push({
          id: `settled-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "SETTLEMENT",
          badge: `OfferSettled · DvP #${log.args.offerId.toString()}`,
          badgeCls: "bg-success-soft text-success-text border border-success-border",
          title: `Liquidação Atômica DvP: ${fmtAddr(log.args.seller)} ↔ ${fmtAddr(log.args.buyer)}`,
          detail: `${formatTokenAmount(log.args.baseAmount)} EURt por ${formatTokenAmount(log.args.grossPrice)} USDt (taxas: ${formatTokenAmount(log.args.sellerFee + log.args.buyerFee)} USDt)`,
        });
      }

      for (const log of revokedRes.logs) {
        items.push({
          id: `revoked-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "REVOCATION",
          badge: "IdentityRevoked",
          badgeCls: "bg-danger-soft text-danger-text border border-danger-border",
          title: `Carteira revogada: ${fmtAddr(log.args.wallet)}`,
          detail: `Motivo técnico: ${log.args.reason} · Por: ${fmtAddr(log.args.revokedBy)}`,
        });
      }

      for (const log of updatedRes.logs) {
        items.push({
          id: `updated-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "IDENTITY",
          badge: "IdentityUpdated",
          badgeCls: "bg-gold-soft text-gold border border-gold-border",
          title: `Identidade técnica atualizada: ${fmtAddr(log.args.wallet)}`,
          detail: `Jurisdição: ${formatJurisdictionLabel(Number(log.args.jurisdiction))} · KYC até ${formatTimestampPtBr(log.args.kycExpiresAt)}`,
        });
      }

      for (const log of upgradedRes.logs) {
        items.push({
          id: `upgraded-${log.transactionHash}-${log.logIndex}`,
          blockNumber: log.blockNumber,
          logIndex: log.logIndex,
          txHash: log.transactionHash,
          timestamp: log.args.timestamp,
          category: "UPGRADE",
          badge: `ComplianceEngineUpgraded v${log.args.version.toString()}`,
          badgeCls: "bg-bronze-soft text-bronze border border-bronze-border",
          title: `Motor de Compliance atualizado para v${log.args.version.toString()}`,
          detail: `Motivo: ${log.args.reason} · Novo motor: ${shortenAddress(log.args.newEngine)}`,
        });
      }

      items.sort((a, b) => {
        if (a.blockNumber !== b.blockNumber) {
          return a.blockNumber > b.blockNumber ? -1 : 1;
        }
        return b.logIndex - a.logIndex;
      });

      const warnings = [
        blockedRes.warning,
        settledRes.warning,
        revokedRes.warning,
        updatedRes.warning,
        upgradedRes.warning,
        autoPauseRes.warning,
        reserveAttestedRes.warning,
      ].filter((w): w is string => Boolean(w));

      const effectiveFromBlocks = [
        blockedRes.scannedFromBlock,
        settledRes.scannedFromBlock,
        revokedRes.scannedFromBlock,
        updatedRes.scannedFromBlock,
        upgradedRes.scannedFromBlock,
        autoPauseRes.scannedFromBlock,
        reserveAttestedRes.scannedFromBlock,
      ];
      const scannedFromBlock = effectiveFromBlocks.reduce((min, cur) =>
        cur < min ? cur : min,
      );

      return {
        items: items.slice(0, 40),
        scannedFromBlock,
        scannedToBlock: toBlock,
        warning: warnings[0] ?? null,
      };
    },
  });

  if (!isDeployed) {
    return (
      <EmptyDeploymentNotice
        chainId={chainId}
        moduleName="Auditoria, Provas & Lastro"
      />
    );
  }

  const gov = governanceQuery.data;
  const reserveAddr = gov?.reserveAttestationAddr ?? contracts.reserveAttestation;
  const reserveConnected = Boolean(
    reserveAddr && reserveAddr.toLowerCase() !== zeroAddress,
  );
  const reserve = gov?.reserveDetails ?? null;

  const isSandboxReady = executionMode === "sandbox" && sandboxEnabledForChain;
  const isWalletReady =
    executionMode === "wallet" &&
    Boolean(connectedAddress) &&
    walletChainId === chainId;

  const canPublishAttestation =
    isSandboxReady || (isWalletReady && Boolean(reserve?.walletIsAttester));
  const canManualUnpause =
    isSandboxReady || (isWalletReady && Boolean(reserve?.walletIsGovernance));
  const canRunWatchdog = isSandboxReady || isWalletReady;

  const refreshAll = async () => {
    onRefreshGlobal();
    await Promise.all([governanceQuery.refetch(), eventsQuery.refetch()]);
  };

  const handlePublishPreset = async (preset: ReservePreset) => {
    if (!reserveAddr || !selectedTokenAddress) return;
    setBusyKey(`attest-${preset}`);
    setFeedback(null);

    const titles: Record<ReservePreset, string> = {
      DEFICIT_95: `Déficit (95%) simulado em ${selectedToken} → Pausa Automática`,
      HEALTHY_100: `Lastro de ${selectedToken} reatestado em 100%`,
      HEALTHY_120: `Lastro de ${selectedToken} reatestado com folga (120%)`,
    };

    try {
      if (isSandboxReady) {
        const res = await callSandboxExecute({
          chainId,
          action: "publishAttestation",
          persona: "ADMIN",
          token: selectedToken,
          preset,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok ? titles[preset] : "Falha ao publicar atestação",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (isWalletReady && publicClient && reserve) {
        const block = await publicClient.getBlock({ blockTag: "latest" });
        const wallTs = BigInt(Math.floor(Date.now() / 1000));
        const nowTs = block.timestamp > wallTs ? block.timestamp : wallTs;
        const validUntil = nowTs + RESERVE_VALIDITY_SECONDS;

        const supply = reserve.currentSupply;
        const attestedReserve =
          preset === "HEALTHY_120"
            ? (supply * 120n) / 100n
            : preset === "DEFICIT_95"
              ? (supply * 95n) / 100n
              : supply;
        const tag =
          preset === "HEALTHY_120" ? "120" : preset === "DEFICIT_95" ? "95" : "100";
        const reportHash = keccak256(
          stringToHex(
            `WALLET_ATTEST_${tag}_${selectedToken.toUpperCase()}_${block.number.toString()}`,
          ),
        );

        const txHash = await writeContractAsync({
          address: reserveAddr,
          abi: ReserveAttestationAbi,
          functionName: "publishAttestation",
          args: [selectedTokenAddress, attestedReserve, validUntil, reportHash],
          chainId,
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: titles[preset],
          message:
            preset === "DEFICIT_95"
              ? `Atestação de déficit publicada on-chain pela carteira conectada. A pausa automática foi acionada em ${selectedToken}.`
              : `Atestação saudável publicada on-chain. Reatestar não despausa automaticamente; use o botão de governança manual se ${selectedToken} estiver pausado.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      await refreshAll();
    } catch (err) {
      const decoded = decodeProtocolError(err, { tokenSymbol: selectedToken });
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleManualUnpause = async () => {
    if (!selectedTokenAddress) return;
    setBusyKey("manual-unpause");
    setFeedback(null);

    try {
      if (isSandboxReady) {
        const res = await callSandboxExecute({
          chainId,
          action: "togglePause",
          persona: "ADMIN",
          token: selectedToken,
          paused: false,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? `${selectedToken} despausado manualmente pela governança`
            : "Falha ao despausar token",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (isWalletReady && publicClient) {
        const txHash = await writeContractAsync({
          address: selectedTokenAddress,
          abi: RegulatedTokenAbi,
          functionName: "unpause",
          chainId,
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: `${selectedToken} despausado manualmente pela governança`,
          message: `Ciclo institucional concluído: movimentações de ${selectedToken} restauradas após confirmação do lastro.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      await refreshAll();
    } catch (err) {
      const decoded = decodeProtocolError(err, { tokenSymbol: selectedToken });
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleWatchdog = async () => {
    if (!reserveAddr || !selectedTokenAddress) return;
    setBusyKey("watchdog");
    setFeedback(null);

    try {
      if (isSandboxReady) {
        const res = await callSandboxExecute({
          chainId,
          action: "checkAndEnforceReserve",
          persona: sandboxPersona,
          token: selectedToken,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? `Watchdog executado (${sandboxPersona}) em ${selectedToken}`
            : "Falha ao executar watchdog",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (isWalletReady && publicClient) {
        const txHash = await writeContractAsync({
          address: reserveAddr,
          abi: ReserveAttestationAbi,
          functionName: "checkAndEnforceReserve",
          args: [selectedTokenAddress],
          chainId,
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: `Watchdog permissionless executado em ${selectedToken}`,
          message:
            "Chamada checkAndEnforceReserve confirmada on-chain pela carteira conectada.",
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      await refreshAll();
    } catch (err) {
      const decoded = decodeProtocolError(err, { tokenSymbol: selectedToken });
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyReportHash = async (hash: Hash) => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopiedHash(true);
      window.setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      // Clipboard indisponível em contexto sem permissão
    }
  };

  const contractEntries: { label: string; address: Address | null }[] = [
    { label: "IdentityRegistry", address: contracts.identityRegistry },
    { label: "ComplianceEngine", address: contracts.complianceEngine },
    { label: "EURt (RegulatedToken)", address: contracts.eurt },
    { label: "USDt (RegulatedToken)", address: contracts.usdt },
    { label: "GBPt (RegulatedToken)", address: contracts.gbpt },
    { label: "SecondaryMarket", address: contracts.secondaryMarket },
    { label: "ReserveAttestation", address: reserveAddr ?? null },
  ];

  // Determina badge e paleta de saúde do lastro
  const coverage = reserve
    ? formatCoveragePctPtBr(reserve.attestedReserve, reserve.currentSupply)
    : { pctNumber: 0, label: "0,00%" };

  let healthBadgeText = "PRONTO (FASE 8)";
  let healthBadgeCls = "bg-gold-soft text-gold border border-gold-border";
  let barFillCls = "bg-success";
  if (reserveConnected && reserve) {
    const validLabel =
      coverage.pctNumber > 100
        ? `LASTRO VÁLIDO (${coverage.label})`
        : "LASTRO 100% VÁLIDO";

    if (reserve.healthy && !reserve.tokenPaused) {
      healthBadgeText = validLabel;
      healthBadgeCls = "bg-success-soft text-success-text border border-success-border";
      barFillCls = "bg-success";
    } else if (reserve.healthy && reserve.tokenPaused) {
      healthBadgeText = `${validLabel} · PAUSADO (AGUARDA UNPAUSE MANUAL)`;
      healthBadgeCls = "bg-warning-soft text-warning-text border border-warning-border";
      barFillCls = "bg-success";
    } else if (reserve.reason === 1) {
      healthBadgeText = reserve.tokenPaused
        ? "DÉFICIT — TOKEN PAUSADO AUTOMATICAMENTE"
        : "DÉFICIT DETECTADO (AUTO-PAUSA INATIVA)";
      healthBadgeCls = "vault-btn-danger";
      barFillCls = "bg-danger";
    } else if (reserve.reason === 2) {
      healthBadgeText = "ATESTAÇÃO EXPIRADA";
      healthBadgeCls = "vault-btn-warning";
      barFillCls = "bg-warning";
    } else {
      healthBadgeText = "SEM ATESTAÇÃO PUBLICADA";
      healthBadgeCls = "bg-elevated text-ink-secondary border border-subtle";
      barFillCls = "bg-ink-muted";
    }
  }

  // Largura visual da barra (escala 0..125% mapeada para 0..100% da barra, com marca fixa em 100% = 80% da largura)
  const barWidthPct = Math.max(0, Math.min(100, (coverage.pctNumber / 125) * 100));

  return (
    <div className="space-y-6">
      {/* ===================================================================== */}
      {/* 1. GOVERNANÇA & CONTRATOS VERIFICADOS + PROVA DE LASTRO (FASE 8)      */}
      {/* ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Card de Governança e Contratos */}
        <section className="lg:col-span-6 vault-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold tracking-tight text-ink">
                Governança &amp; Contratos Verificados
              </h2>
              <p className="text-xs text-ink-secondary mt-0.5">
                Parâmetros lidos ao vivo da rede · Bloco de deploy:{" "}
                <span className="font-mono font-semibold text-ink">
                  {deployedBlock !== null
                    ? `#${deployedBlock.toLocaleString("pt-BR")}`
                    : "—"}
                </span>
              </p>
            </div>
            <span className="rounded-full bg-gold-soft border border-gold-border px-2.5 py-0.5 font-mono text-[11px] font-semibold text-gold">
              engineVersion: v{gov?.engineVersion?.toString() ?? "1"}
            </span>
          </div>

          {/* KPIs de Governança */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="vault-card-elevated rounded-xl p-3.5">
              <div className="text-[11px] text-ink-secondary">Teto de Concentração</div>
              <div className="mt-1 font-mono font-bold text-ink">
                {formatBpsPercentPtBr(gov?.maxConcentrationBps ?? 2000)}
              </div>
            </div>
            <div className="vault-card-elevated rounded-xl p-3.5">
              <div className="text-[11px] text-ink-secondary">Taxas Mercado (V / C / P)</div>
              <div className="mt-1 font-mono font-bold text-ink">
                {gov
                  ? `${gov.feeConfig.sellerFeeBps} / ${gov.feeConfig.buyerFeeBps} / ${gov.feeConfig.primaryFeeBps} bps`
                  : "50 / 50 / 50 bps"}
              </div>
            </div>
            <div className="vault-card-elevated rounded-xl p-3.5">
              <div className="text-[11px] text-ink-secondary">Supply EURt</div>
              <div className="mt-1 font-mono font-bold text-ink">
                {formatTokenAmount(gov?.eurtTotalSupply)} EURt
              </div>
            </div>
          </div>

          {/* Tabela de Endereços */}
          <div className="divide-y divide-subtle rounded-xl border border-subtle overflow-hidden text-xs bg-elevated-soft/70">
            {contractEntries.map((item) => {
              const url = item.address
                ? getExplorerAddressUrl(chainId, item.address)
                : null;
              return (
                <div
                  key={item.label}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 hover:bg-surface-solid/60 transition-colors"
                >
                  <span className="font-semibold text-ink">
                    {item.label}
                  </span>
                  {item.address ? (
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="text-ink-secondary break-all">{item.address}</span>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-sans font-semibold text-gold hover:text-gold-hover hover:underline shrink-0"
                        >
                          Explorador ↗
                        </a>
                      )}
                    </div>
                  ) : (
                    <span className="text-[11px] text-ink-muted">
                      Não acoplado (opcional)
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Card Evoluído: Prova de Lastro (ReserveAttestation + Pausa Automática) */}
        <section className="lg:col-span-6 vault-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-serif text-lg sm:text-xl font-semibold tracking-tight text-ink">
                Prova de Lastro (<code className="font-mono text-sm">ReserveAttestation</code> + Pausa Automática)
              </h2>
              <p className="text-xs text-ink-secondary mt-0.5">
                Leitura ao vivo via <code className="font-mono text-ink">getReserveHealth()</code> e{" "}
                <code className="font-mono text-ink">getLatestAttestation()</code>
              </p>
            </div>

            {/* Seletor EURt / USDt / GBPt */}
            <div className="inline-flex rounded-lg border border-subtle bg-elevated-soft p-0.5 text-xs">
              {REGULATED_TOKENS.map((t) => (
                <button
                  key={t.symbol}
                  type="button"
                  onClick={() => setSelectedToken(t.symbol)}
                  className={`rounded-md px-2.5 py-1 font-mono font-semibold transition cursor-pointer ${
                    selectedToken === t.symbol
                      ? "vault-btn-gold shadow-xs"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  {t.symbol}
                </button>
              ))}
            </div>
          </div>

          {/* Badge de Saúde */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span
              className={`inline-flex items-center rounded-full px-3 py-1 text-[11px] font-bold tracking-wide ${healthBadgeCls}`}
            >
              {healthBadgeText}
            </span>
            {reserveConnected && reserve && (
              <span className="text-[11px] font-medium text-ink-secondary">
                Auto-Pausa:{" "}
                <strong
                  className={
                    reserve.autoPauseEnabled ? "text-success-text" : "text-warning-text"
                  }
                >
                  {reserve.autoPauseEnabled ? "ATIVA" : "INATIVA"}
                </strong>{" "}
                · Relatório <span className="font-mono">#{reserve.reportCount.toString()}</span>
              </span>
            )}
          </div>

          {!reserveConnected ? (
            <div className="rounded-xl border border-gold-border bg-gold-soft p-4 text-xs text-ink space-y-2">
              <p className="font-semibold text-gold">
                Pronto para acoplamento sem redeployment do núcleo (address(0))
              </p>
              <p className="leading-relaxed text-ink-secondary">
                O contrato <code className="font-mono text-ink">RegulatedToken</code> já expõe o gancho{" "}
                <code className="font-mono text-ink">setReserveAttestation(address, reason)</code> validado via ERC-165.
                Implante <code className="font-mono text-ink">ReserveAttestation</code> via{" "}
                <code className="font-mono text-ink">DeployProtocol.s.sol</code> para habilitar bloqueio preventivo de <code className="font-mono text-ink">mint</code> e pausa automática em déficit ou expiração.
              </p>
            </div>
          ) : reserve ? (
            <div className="space-y-4 text-xs">
              {/* Índice de Cobertura + Barra Comparativa Lastro vs. Oferta */}
              <div className="vault-card-elevated rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-ink-secondary">
                      Índice de Cobertura ({selectedToken})
                    </div>
                    <div
                      className={`text-2xl font-mono font-bold mt-0.5 ${
                        coverage.pctNumber >= 100
                          ? "text-success-text"
                          : "text-danger-text"
                      }`}
                    >
                      {coverage.label}
                    </div>
                  </div>
                  <div className="text-right font-mono text-[11px] text-ink-secondary space-y-0.5">
                    <div>
                      Lastro:{" "}
                      <strong className="text-ink">
                        {formatTokenAmount(reserve.attestedReserve)} {selectedToken}
                      </strong>
                    </div>
                    <div>
                      Oferta Circulante:{" "}
                      <strong className="text-ink">
                        {formatTokenAmount(reserve.currentSupply)} {selectedToken}
                      </strong>
                    </div>
                  </div>
                </div>

                {/* Barra comparativa (marca de 100% posicionada em 80% da barra -> escala 0..125%) */}
                <div className="relative h-3 w-full overflow-hidden rounded-full bg-elevated border border-subtle">
                  <div
                    className={`h-full transition-all duration-300 ${barFillCls}`}
                    style={{ width: `${barWidthPct}%` }}
                  />
                  <div
                    title="Limiar mínimo 100% (paridade 1:1)"
                    className="absolute top-0 bottom-0 w-0.5 bg-ink/75"
                    style={{ left: "80%" }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-ink-muted font-mono">
                  <span>0%</span>
                  <span className="font-semibold text-ink-secondary">
                    100% (Lastro 1:1)
                  </span>
                  <span>125%</span>
                </div>
              </div>

              {/* Metadados da Última Atestação (Zero PII) */}
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="vault-card-elevated rounded-xl p-3">
                  <dt className="text-[11px] text-ink-secondary">
                    Validade (America/Sao_Paulo)
                  </dt>
                  <dd className="font-mono font-semibold text-ink mt-1">
                    {reserve.validUntil > 0n
                      ? formatTimestampPtBr(reserve.validUntil)
                      : "—"}
                  </dd>
                </div>
                <div className="vault-card-elevated rounded-xl p-3">
                  <dt className="text-[11px] text-ink-secondary">
                    Estado do Token ({selectedToken})
                  </dt>
                  <dd
                    className={`font-semibold mt-1 ${
                      reserve.tokenPaused ? "text-danger-text" : "text-success-text"
                    }`}
                  >
                    {reserve.tokenPaused
                      ? "PAUSADO (transferências bloqueadas)"
                      : "ATIVO (operações normais)"}
                  </dd>
                </div>
                <div className="vault-card-elevated rounded-xl p-3 sm:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11px] text-ink-secondary">
                      Hash do Relatório Técnico (Zero PII) · Auditor
                    </dt>
                    <button
                      type="button"
                      onClick={() => handleCopyReportHash(reserve.reportHash)}
                      className="vault-btn-secondary rounded-md px-2.5 py-0.5 text-[10px] font-semibold cursor-pointer"
                    >
                      {copiedHash ? "Copiado ✓" : "Copiar hash"}
                    </button>
                  </div>
                  <dd
                    title={reserve.reportHash}
                    className="font-mono text-[11px] text-ink mt-1 break-all"
                  >
                    {shortenHash(reserve.reportHash)} · Auditor:{" "}
                    {shortenAddress(reserve.auditor)}
                  </dd>
                </div>
              </dl>

              {/* Controles Interativos de Demonstração (Fase 8) */}
              <div className="vault-card-elevated rounded-xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold text-ink">
                    Controles de Prova de Lastro &amp; Watchdog
                  </span>
                  <span className="text-[11px] text-ink-muted">
                    {isSandboxReady
                      ? `Sandbox ativo (Atestação: ADMIN · Watchdog: ${sandboxPersona})`
                      : isWalletReady
                        ? "Carteira conectada (RBAC on-chain)"
                        : "Modo leitura — ative Sandbox ou conecte carteira"}
                  </span>
                </div>

                {/* Destaque para Recuperação Institucional Manual quando pausado + saudável */}
                {reserve.tokenPaused && reserve.healthy && (
                  <div className="rounded-xl border border-success-border bg-success-soft p-3.5 space-y-2.5">
                    <p className="text-ink font-semibold">
                      Lastro restabelecido! Retomada exige governança manual (Privilégio Mínimo).
                    </p>
                    <p className="text-ink-secondary leading-relaxed">
                      O contrato <code className="font-mono text-ink">ReserveAttestation</code> jamais chama{" "}
                      <code className="font-mono text-ink">unpause()</code> automaticamente. Confirme a retomada manual abaixo para liberar novamente transferências e o mercado secundário.
                    </p>
                    <button
                      type="button"
                      disabled={!canManualUnpause || busyKey !== null}
                      onClick={handleManualUnpause}
                      className="vault-btn-success w-full rounded-lg px-3.5 py-2 text-xs font-bold disabled:opacity-45 cursor-pointer"
                    >
                      {busyKey === "manual-unpause"
                        ? "Despausando token…"
                        : `Despausar Token ${selectedToken} (Governança Manual)`}
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("DEFICIT_95")}
                    className="vault-btn-danger rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-DEFICIT_95"
                      ? "Publicando déficit…"
                      : "Simular Déficit (95%) → Pausa Automática"}
                  </button>

                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("HEALTHY_100")}
                    className="rounded-lg border border-success-border bg-success-soft px-3 py-2 text-xs font-semibold text-success-text hover:opacity-85 disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-HEALTHY_100"
                      ? "Reatestando 100%…"
                      : "Reatestar Lastro (100%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("HEALTHY_120")}
                    className="rounded-lg border border-gold-border bg-gold-soft px-3 py-2 text-xs font-semibold text-gold hover:border-active disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-HEALTHY_120"
                      ? "Reatestando 120%…"
                      : "Reatestar com Folga (120%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canRunWatchdog || busyKey !== null}
                    onClick={handleWatchdog}
                    className="vault-btn-secondary rounded-lg px-3 py-2 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "watchdog"
                      ? "Executando watchdog…"
                      : "Executar Watchdog (checkAndEnforceReserve)"}
                  </button>
                </div>

                <p className="text-[11px] text-ink-secondary leading-relaxed">
                  <strong className="text-ink">Ciclo seguro:</strong> Simular déficit pausa{" "}
                  <code className="font-mono text-ink">{selectedToken}</code> imediatamente na EVM. Reatestar em 100% ou 120% restaura o índice mas{" "}
                  <strong className="text-ink">não despausa</strong> até a confirmação humana de{" "}
                  <code className="font-mono text-ink">GOVERNANCE_ROLE</code>. O Watchdog é{" "}
                  <em>permissionless</em> (qualquer persona ou carteira pode acioná-lo).
                </p>
              </div>

              {feedback && (
                <ActionFeedbackCard
                  feedback={feedback}
                  chainId={chainId}
                  onDismiss={() => setFeedback(null)}
                />
              )}
            </div>
          ) : (
            <p className="text-xs text-ink-secondary">
              Carregando saúde do lastro em{" "}
              <code className="font-mono text-ink">{reserveAddr}</code>…
            </p>
          )}
        </section>
      </div>

      {/* ===================================================================== */}
      {/* 2. PROVAS ON-CHAIN OFICIAIS (proofs & blockedProofs)                  */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="font-serif text-lg sm:text-xl font-semibold tracking-tight text-ink">
            Provas On-Chain Oficiais Sincronizadas
          </h2>
          <p className="text-xs text-ink-secondary mt-0.5">
            Evidências criptográficas de operações aprovadas, trilha auditável M1, liquidação DvP e transações revertidas on-chain (<code className="font-mono text-ink">status = 0</code>).
          </p>
        </div>

        {!deployment.proofs && !deployment.blockedProofs ? (
          <div className="rounded-xl border border-dashed border-strong bg-elevated-soft p-5 text-xs text-ink-secondary">
            Nenhuma prova oficial sincronizada para esta rede ainda. Execute{" "}
            <code className="font-mono text-ink">GenerateProofs.s.sol</code>,{" "}
            <code className="font-mono text-ink">scripts/broadcast-blocked-proof.sh</code> e{" "}
            <code className="font-mono text-ink">npm run sync:deployments</code>.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* Provas de Execução (P2P, M1, DvP) */}
            {deployment.proofs && (
              <>
                <div className="rounded-xl border border-success-border bg-success-soft p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Prova 1 · Transferência P2P Aprovada
                    </span>
                    <span className="vault-btn-success rounded-full px-2.5 py-0.5 text-[10px] font-bold">
                      SUCCESS
                    </span>
                  </div>
                  <p className="text-ink-secondary leading-relaxed">
                    <span className="font-mono font-semibold text-ink">
                      {formatTokenAmount(BigInt(deployment.proofs.proof1P2P.amount))} EURt
                    </span>{" "}
                    enviados de W1 para W2 com compliance 100% válido.
                  </p>
                </div>

                <div className="rounded-xl border border-warning-border bg-warning-soft p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Prova 2 · Auditoria Multi-Falha M1
                    </span>
                    <span className="vault-btn-warning rounded-full px-2.5 py-0.5 text-[10px] font-bold font-mono">
                      {deployment.proofs.proof2AuditM1.failureMaskHex}
                    </span>
                  </div>
                  <p className="text-ink-secondary leading-relaxed">
                    Evento <code className="font-mono text-ink">TransferAttemptBlocked</code> gravado para W6 → W8 (500 EURt): Carência + Concentração (máx.{" "}
                    <span className="font-mono font-semibold text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof2AuditM1.maxAllowedAmount),
                      )}{" "}
                      EURt
                    </span>
                    ).
                  </p>
                </div>

                <div className="rounded-xl border border-gold-border bg-gold-soft p-4 space-y-2 md:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Prova 3 · Liquidação Atômica DvP (Oferta #{deployment.proofs.proof3DvP.offerId} / Bid #{deployment.proofs.proof3DvP.bidId})
                    </span>
                    <span className="vault-btn-gold rounded-full px-2.5 py-0.5 text-[10px] font-bold">
                      SETTLED DvP
                    </span>
                  </div>
                  <p className="text-ink-secondary leading-relaxed">
                    <strong className="font-mono text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.baseAmountEurt),
                      )}{" "}
                      EURt
                    </strong>{" "}
                    liquidados por{" "}
                    <strong className="font-mono text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.grossPriceUsdt),
                      )}{" "}
                      USDt
                    </strong>{" "}
                    brutos · Líquido vendedor:{" "}
                    <span className="font-mono font-semibold text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.sellerNetUsdt),
                      )}{" "}
                      USDt
                    </span>{" "}
                    · Receita plataforma:{" "}
                    <span className="font-mono font-semibold text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.platformFeeUsdt),
                      )}{" "}
                      USDt
                    </span>
                    .
                  </p>
                </div>
              </>
            )}

            {/* Provas de Bloqueio Revertidas On-Chain (B1 e B2) */}
            {deployment.blockedProofs &&
              [
                {
                  title: "Prova B1 · Tentativa Direta de Burla (Carência W6 → W2)",
                  item: deployment.blockedProofs.proofB1LockupRevert,
                },
                {
                  title: "Prova B2 · Destinatário Não Cadastrado (W1 → W3)",
                  item: deployment.blockedProofs.proofB2UnregisteredRevert,
                },
              ].map(({ title, item }) => {
                const url =
                  item.explorerUrl ?? getExplorerTxUrl(chainId, item.txHash);
                return (
                  <div
                    key={title}
                    className="rounded-xl border border-danger-border bg-danger-soft p-4 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-ink">{title}</span>
                      <span className="vault-btn-danger rounded-full px-2.5 py-0.5 text-[10px] font-bold font-mono">
                        REVERTED (status = {item.status})
                      </span>
                    </div>
                    <p className="text-ink-secondary leading-relaxed">
                      Erro validado:{" "}
                      <code className="font-mono font-semibold text-danger-text">
                        {item.expectedError}
                      </code>{" "}
                      {item.errorSelector && (
                        <span className="font-mono text-[11px] text-ink-muted">
                          ({item.errorSelector})
                        </span>
                      )}{" "}
                      · Bloco <span className="font-mono">#{item.blockNumber.toLocaleString("pt-BR")}</span> · Gas{" "}
                      <span className="font-mono">{item.gasUsed.toLocaleString("pt-BR")}</span>
                    </p>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] pt-1">
                      <span className="text-ink">
                        Tx: {shortenHash(item.txHash)}
                      </span>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-sans font-semibold text-danger-text underline hover:opacity-80"
                        >
                          Ver revert no explorador ↗
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* 3. FEED DE EVENTOS ON-CHAIN (fetchLogsPaginated — 2 lotes AUD7-05)    */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-serif text-lg sm:text-xl font-semibold tracking-tight text-ink">
              Trilha Auditável de Eventos On-Chain
            </h2>
            <p className="text-xs text-ink-secondary mt-0.5">
              Leitura paginada segura via <code className="font-mono text-ink">eth_getLogs</code> em janelas de 5.000 blocos (incluindo{" "}
              <code className="font-mono text-ink">ReserveAttested</code> e{" "}
              <code className="font-mono text-ink">AutoPauseTriggered</code>)
              {eventsQuery.data && (
                <>
                  {" "}
                  (blocos{" "}
                  <span className="font-mono text-ink">
                    #{eventsQuery.data.scannedFromBlock.toLocaleString("pt-BR")}
                  </span>{" "}
                  →{" "}
                  <span className="font-mono text-ink">
                    #{eventsQuery.data.scannedToBlock.toLocaleString("pt-BR")}
                  </span>
                  )
                </>
              )}
              .
            </p>
          </div>
          <button
            type="button"
            onClick={() => eventsQuery.refetch()}
            className="vault-btn-secondary rounded-lg px-3.5 py-1.5 text-xs font-semibold cursor-pointer"
          >
            {eventsQuery.isFetching ? "Lendo logs…" : "Recarregar Feed"}
          </button>
        </div>

        {eventsQuery.data?.warning && (
          <div className="rounded-xl border border-warning-border bg-warning-soft px-3.5 py-2.5 text-xs text-warning-text">
            {eventsQuery.data.warning}
          </div>
        )}

        {eventsQuery.isLoading ? (
          <div className="vault-card-elevated rounded-xl p-6 text-center text-xs text-ink-secondary">
            Consultando eventos recentes em janelas paginadas…
          </div>
        ) : !eventsQuery.data || eventsQuery.data.items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-strong bg-elevated-soft p-6 text-center text-xs text-ink-secondary">
            Nenhum evento encontrado na janela consultada. Execute uma transferência, auditoria, atestação de lastro ou alteração de compliance para visualizar a trilha em tempo real.
          </div>
        ) : (
          <ol className="space-y-3">
            {eventsQuery.data.items.map((ev) => {
              const url = getExplorerTxUrl(chainId, ev.txHash);
              return (
                <li
                  key={ev.id}
                  className="vault-card-elevated rounded-xl p-4 text-xs space-y-1.5 hover:border-strong transition-colors"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${ev.badgeCls}`}
                      >
                        {ev.badge}
                      </span>
                      <strong className="text-ink">{ev.title}</strong>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px] text-ink-muted">
                      <span>Bloco #{ev.blockNumber.toLocaleString("pt-BR")}</span>
                      <span>·</span>
                      <span>{formatTimestampPtBr(ev.timestamp)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-ink-secondary">
                    <span>{ev.detail}</span>
                    {url ? (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-[11px] font-semibold text-gold hover:text-gold-hover hover:underline shrink-0"
                      >
                        {shortenHash(ev.txHash)} ↗
                      </a>
                    ) : (
                      <span className="font-mono text-[11px] text-ink-muted shrink-0">
                        {shortenHash(ev.txHash)}
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
