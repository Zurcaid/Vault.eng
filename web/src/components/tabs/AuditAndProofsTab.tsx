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
          badgeCls: "bg-rose-700 text-white",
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
          badgeCls: "bg-teal-100 text-teal-800",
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
          badgeCls: "bg-rose-100 text-rose-800",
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
          badgeCls: "bg-emerald-100 text-emerald-800",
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
          badgeCls: "bg-rose-100 text-rose-800",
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
          badgeCls: "bg-indigo-100 text-indigo-800",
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
          badgeCls: "bg-violet-100 text-violet-800",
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
  let healthBadgeCls = "bg-indigo-50 text-indigo-800";
  let barFillCls = "bg-emerald-500";
  if (reserveConnected && reserve) {
    const validLabel =
      coverage.pctNumber > 100
        ? `LASTRO VÁLIDO (${coverage.label})`
        : "LASTRO 100% VÁLIDO";

    if (reserve.healthy && !reserve.tokenPaused) {
      healthBadgeText = validLabel;
      healthBadgeCls = "bg-emerald-100 text-emerald-800";
      barFillCls = "bg-emerald-500";
    } else if (reserve.healthy && reserve.tokenPaused) {
      healthBadgeText = `${validLabel} · PAUSADO (AGUARDA UNPAUSE MANUAL)`;
      healthBadgeCls = "bg-amber-100 text-amber-900";
      barFillCls = "bg-emerald-500";
    } else if (reserve.reason === 1) {
      healthBadgeText = reserve.tokenPaused
        ? "DÉFICIT — TOKEN PAUSADO AUTOMATICAMENTE"
        : "DÉFICIT DETECTADO (AUTO-PAUSA INATIVA)";
      healthBadgeCls = "bg-rose-600 text-white";
      barFillCls = "bg-rose-500";
    } else if (reserve.reason === 2) {
      healthBadgeText = "ATESTAÇÃO EXPIRADA";
      healthBadgeCls = "bg-amber-500 text-white";
      barFillCls = "bg-amber-500";
    } else {
      healthBadgeText = "SEM ATESTAÇÃO PUBLICADA";
      healthBadgeCls = "bg-slate-200 text-slate-800";
      barFillCls = "bg-slate-400";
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
        <section className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Governança &amp; Contratos Verificados
              </h3>
              <p className="text-xs text-slate-500">
                Parâmetros lidos ao vivo da rede · Bloco de deploy:{" "}
                <span className="font-mono font-semibold text-slate-800">
                  {deployedBlock !== null
                    ? `#${deployedBlock.toLocaleString("pt-BR")}`
                    : "—"}
                </span>
              </p>
            </div>
            <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-semibold text-indigo-700">
              engineVersion: v{gov?.engineVersion?.toString() ?? "1"}
            </span>
          </div>

          {/* KPIs de Governança */}
          <div className="grid grid-cols-3 gap-2.5 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">Teto de Concentração</div>
              <div className="mt-0.5 font-mono font-bold text-slate-900">
                {formatBpsPercentPtBr(gov?.maxConcentrationBps ?? 2000)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">Taxas Mercado (V / C / P)</div>
              <div className="mt-0.5 font-mono font-bold text-slate-900">
                {gov
                  ? `${gov.feeConfig.sellerFeeBps} / ${gov.feeConfig.buyerFeeBps} / ${gov.feeConfig.primaryFeeBps} bps`
                  : "50 / 50 / 50 bps"}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-500">Supply EURt</div>
              <div className="mt-0.5 font-mono font-bold text-slate-900">
                {formatTokenAmount(gov?.eurtTotalSupply)} EURt
              </div>
            </div>
          </div>

          {/* Tabela de Endereços */}
          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 overflow-hidden text-xs">
            {contractEntries.map((item) => {
              const url = item.address
                ? getExplorerAddressUrl(chainId, item.address)
                : null;
              return (
                <div
                  key={item.label}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-white"
                >
                  <span className="font-semibold text-slate-800">
                    {item.label}
                  </span>
                  {item.address ? (
                    <div className="flex items-center gap-2 font-mono text-[11px]">
                      <span className="text-slate-600">{item.address}</span>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-sans font-semibold text-indigo-700 hover:underline"
                        >
                          Explorador ↗
                        </a>
                      )}
                    </div>
                  ) : (
                    <span className="text-[11px] text-slate-400">
                      Não acoplado (opcional)
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Card Evoluído: Prova de Lastro (ReserveAttestation + Pausa Automática) */}
        <section className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Prova de Lastro (<code className="font-mono text-xs">ReserveAttestation</code> + Pausa Automática)
              </h3>
              <p className="text-xs text-slate-500">
                Leitura ao vivo via <code className="font-mono">getReserveHealth()</code> e{" "}
                <code className="font-mono">getLatestAttestation()</code>
              </p>
            </div>

            {/* Seletor EURt / USDt / GBPt */}
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
              {REGULATED_TOKENS.map((t) => (
                <button
                  key={t.symbol}
                  type="button"
                  onClick={() => setSelectedToken(t.symbol)}
                  className={`rounded-md px-2.5 py-1 font-semibold transition cursor-pointer ${
                    selectedToken === t.symbol
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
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
              <span className="text-[11px] font-medium text-slate-600">
                Auto-Pausa:{" "}
                <strong
                  className={
                    reserve.autoPauseEnabled ? "text-emerald-700" : "text-amber-700"
                  }
                >
                  {reserve.autoPauseEnabled ? "ATIVA" : "INATIVA"}
                </strong>{" "}
                · Relatório #{reserve.reportCount.toString()}
              </span>
            )}
          </div>

          {!reserveConnected ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-xs text-indigo-950 space-y-2">
              <p className="font-semibold">
                Pronto para acoplamento sem redeployment do núcleo (address(0))
              </p>
              <p className="leading-relaxed text-indigo-900">
                O contrato <code className="font-mono">RegulatedToken</code> já expõe o gancho{" "}
                <code className="font-mono">setReserveAttestation(address, reason)</code> validado via ERC-165.
                Implante <code className="font-mono">ReserveAttestation</code> via{" "}
                <code className="font-mono">DeployProtocol.s.sol</code> para habilitar bloqueio preventivo de <code className="font-mono">mint</code> e pausa automática em déficit ou expiração.
              </p>
            </div>
          ) : reserve ? (
            <div className="space-y-4 text-xs">
              {/* Índice de Cobertura + Barra Comparativa Lastro vs. Oferta */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className="text-[11px] text-slate-500">
                      Índice de Cobertura ({selectedToken})
                    </div>
                    <div
                      className={`text-xl font-mono font-bold ${
                        coverage.pctNumber >= 100
                          ? "text-emerald-700"
                          : "text-rose-700"
                      }`}
                    >
                      {coverage.label}
                    </div>
                  </div>
                  <div className="text-right font-mono text-[11px] text-slate-700">
                    <div>
                      Lastro:{" "}
                      <strong>
                        {formatTokenAmount(reserve.attestedReserve)} {selectedToken}
                      </strong>
                    </div>
                    <div>
                      Oferta Circulante:{" "}
                      <strong>
                        {formatTokenAmount(reserve.currentSupply)} {selectedToken}
                      </strong>
                    </div>
                  </div>
                </div>

                {/* Barra comparativa (marca de 100% posicionada em 80% da barra -> escala 0..125%) */}
                <div className="relative h-3 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full transition-all duration-300 ${barFillCls}`}
                    style={{ width: `${barWidthPct}%` }}
                  />
                  <div
                    title="Limiar mínimo 100% (paridade 1:1)"
                    className="absolute top-0 bottom-0 w-0.5 bg-slate-900/75"
                    style={{ left: "80%" }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-slate-500 font-mono">
                  <span>0%</span>
                  <span className="font-semibold text-slate-700">
                    100% (Lastro 1:1)
                  </span>
                  <span>125%</span>
                </div>
              </div>

              {/* Metadados da Última Atestação (Zero PII) */}
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200">
                  <dt className="text-[11px] text-slate-500">
                    Validade (America/Sao_Paulo)
                  </dt>
                  <dd className="font-mono font-semibold text-slate-900 mt-0.5">
                    {reserve.validUntil > 0n
                      ? formatTimestampPtBr(reserve.validUntil)
                      : "—"}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200">
                  <dt className="text-[11px] text-slate-500">
                    Estado do Token ({selectedToken})
                  </dt>
                  <dd
                    className={`font-semibold mt-0.5 ${
                      reserve.tokenPaused ? "text-rose-700" : "text-emerald-700"
                    }`}
                  >
                    {reserve.tokenPaused
                      ? "PAUSADO (transferências bloqueadas)"
                      : "ATIVO (operações normais)"}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200 sm:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11px] text-slate-500">
                      Hash do Relatório Técnico (Zero PII) · Auditor
                    </dt>
                    <button
                      type="button"
                      onClick={() => handleCopyReportHash(reserve.reportHash)}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                    >
                      {copiedHash ? "Copiado ✓" : "Copiar hash"}
                    </button>
                  </div>
                  <dd
                    title={reserve.reportHash}
                    className="font-mono text-[11px] text-slate-800 mt-1 break-all"
                  >
                    {shortenHash(reserve.reportHash)} · Auditor:{" "}
                    {shortenAddress(reserve.auditor)}
                  </dd>
                </div>
              </dl>

              {/* Controles Interativos de Demonstração (Fase 8) */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <span className="font-semibold text-slate-900">
                    Controles de Prova de Lastro &amp; Watchdog
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {isSandboxReady
                      ? `Sandbox ativo (Atestação: ADMIN · Watchdog: ${sandboxPersona})`
                      : isWalletReady
                        ? "Carteira conectada (RBAC on-chain)"
                        : "Modo leitura — ative Sandbox ou conecte carteira"}
                  </span>
                </div>

                {/* Destaque para Recuperação Institucional Manual quando pausado + saudável */}
                {reserve.tokenPaused && reserve.healthy && (
                  <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 space-y-2">
                    <p className="text-emerald-950 font-semibold">
                      Lastro restabelecido! Retomada exige governança manual (Privilégio Mínimo).
                    </p>
                    <p className="text-emerald-900 leading-relaxed">
                      O contrato <code className="font-mono">ReserveAttestation</code> jamais chama{" "}
                      <code className="font-mono">unpause()</code> automaticamente. Confirme a retomada manual abaixo para liberar novamente transferências e o mercado secundário.
                    </p>
                    <button
                      type="button"
                      disabled={!canManualUnpause || busyKey !== null}
                      onClick={handleManualUnpause}
                      className="w-full rounded-lg bg-emerald-700 px-3 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-800 disabled:opacity-50 cursor-pointer"
                    >
                      {busyKey === "manual-unpause"
                        ? "Despausando token…"
                        : `Despausar Token ${selectedToken} (Governança Manual)`}
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("DEFICIT_95")}
                    className="rounded-lg border border-rose-300 bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-DEFICIT_95"
                      ? "Publicando déficit…"
                      : "Simular Déficit (95%) → Pausa Automática"}
                  </button>

                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("HEALTHY_100")}
                    className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 hover:bg-emerald-100 disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-HEALTHY_100"
                      ? "Reatestando 100%…"
                      : "Reatestar Lastro (100%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("HEALTHY_120")}
                    className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-900 hover:bg-indigo-100 disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-HEALTHY_120"
                      ? "Reatestando 120%…"
                      : "Reatestar com Folga (120%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canRunWatchdog || busyKey !== null}
                    onClick={handleWatchdog}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "watchdog"
                      ? "Executando watchdog…"
                      : "Executar Watchdog (checkAndEnforceReserve)"}
                  </button>
                </div>

                <p className="text-[11px] text-slate-500 leading-relaxed">
                  <strong>Ciclo seguro:</strong> Simular déficit pausa{" "}
                  <code className="font-mono">{selectedToken}</code> imediatamente na EVM. Reatestar em 100% ou 120% restaura o índice mas{" "}
                  <strong>não despausa</strong> até a confirmação humana de{" "}
                  <code className="font-mono">GOVERNANCE_ROLE</code>. O Watchdog é{" "}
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
            <p className="text-xs text-slate-500">
              Carregando saúde do lastro em{" "}
              <code className="font-mono">{reserveAddr}</code>…
            </p>
          )}
        </section>
      </div>

      {/* ===================================================================== */}
      {/* 2. PROVAS ON-CHAIN OFICIAIS (proofs & blockedProofs)                  */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Provas On-Chain Oficiais Sincronizadas
          </h3>
          <p className="text-xs text-slate-500">
            Evidências criptográficas de operações aprovadas, trilha auditável M1, liquidação DvP e transações revertidas on-chain (<code className="font-mono">status = 0</code>).
          </p>
        </div>

        {!deployment.proofs && !deployment.blockedProofs ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 text-xs text-slate-600">
            Nenhuma prova oficial sincronizada para esta rede ainda. Execute{" "}
            <code className="font-mono">GenerateProofs.s.sol</code>,{" "}
            <code className="font-mono">scripts/broadcast-blocked-proof.sh</code> e{" "}
            <code className="font-mono">npm run sync:deployments</code>.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* Provas de Execução (P2P, M1, DvP) */}
            {deployment.proofs && (
              <>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-emerald-950">
                      Prova 1 · Transferência P2P Aprovada
                    </span>
                    <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[10px] font-bold text-white">
                      SUCCESS
                    </span>
                  </div>
                  <p className="text-slate-700">
                    <span className="font-mono font-semibold">
                      {formatTokenAmount(BigInt(deployment.proofs.proof1P2P.amount))} EURt
                    </span>{" "}
                    enviados de W1 para W2 com compliance 100% válido.
                  </p>
                </div>

                <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-amber-950">
                      Prova 2 · Auditoria Multi-Falha M1
                    </span>
                    <span className="rounded-full bg-amber-600 px-2 py-0.5 text-[10px] font-bold text-white font-mono">
                      {deployment.proofs.proof2AuditM1.failureMaskHex}
                    </span>
                  </div>
                  <p className="text-slate-700">
                    Evento <code className="font-mono">TransferAttemptBlocked</code> gravado para W6 → W8 (500 EURt): Carência + Concentração (máx.{" "}
                    <span className="font-mono font-semibold">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof2AuditM1.maxAllowedAmount),
                      )}{" "}
                      EURt
                    </span>
                    ).
                  </p>
                </div>

                <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-1.5 md:col-span-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-indigo-950">
                      Prova 3 · Liquidação Atômica DvP (Oferta #{deployment.proofs.proof3DvP.offerId} / Bid #{deployment.proofs.proof3DvP.bidId})
                    </span>
                    <span className="rounded-full bg-indigo-600 px-2 py-0.5 text-[10px] font-bold text-white">
                      SETTLED DvP
                    </span>
                  </div>
                  <p className="text-slate-700">
                    <strong>
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.baseAmountEurt),
                      )}{" "}
                      EURt
                    </strong>{" "}
                    liquidados por{" "}
                    <strong>
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.grossPriceUsdt),
                      )}{" "}
                      USDt
                    </strong>{" "}
                    brutos · Líquido vendedor:{" "}
                    <span className="font-mono font-semibold">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof3DvP.sellerNetUsdt),
                      )}{" "}
                      USDt
                    </span>{" "}
                    · Receita plataforma:{" "}
                    <span className="font-mono font-semibold">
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
                    className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 space-y-1.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-rose-950">{title}</span>
                      <span className="rounded-full bg-rose-700 px-2 py-0.5 text-[10px] font-bold text-white font-mono">
                        REVERTED (status = {item.status})
                      </span>
                    </div>
                    <p className="text-rose-900">
                      Erro validado:{" "}
                      <code className="font-mono font-semibold">
                        {item.expectedError}
                      </code>{" "}
                      {item.errorSelector && (
                        <span className="font-mono text-[11px] text-rose-700">
                          ({item.errorSelector})
                        </span>
                      )}{" "}
                      · Bloco #{item.blockNumber.toLocaleString("pt-BR")} · Gas{" "}
                      {item.gasUsed.toLocaleString("pt-BR")}
                    </p>
                    <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] pt-1">
                      <span className="text-slate-700">
                        Tx: {shortenHash(item.txHash)}
                      </span>
                      {url && (
                        <a
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-sans font-semibold text-rose-800 underline"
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
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Trilha Auditável de Eventos On-Chain
            </h3>
            <p className="text-xs text-slate-500">
              Leitura paginada segura via <code className="font-mono">eth_getLogs</code> em janelas de 5.000 blocos (incluindo{" "}
              <code className="font-mono">ReserveAttested</code> e{" "}
              <code className="font-mono">AutoPauseTriggered</code>)
              {eventsQuery.data && (
                <>
                  {" "}
                  (blocos{" "}
                  <span className="font-mono">
                    #{eventsQuery.data.scannedFromBlock.toLocaleString("pt-BR")}
                  </span>{" "}
                  →{" "}
                  <span className="font-mono">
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
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            {eventsQuery.isFetching ? "Lendo logs…" : "Recarregar Feed"}
          </button>
        </div>

        {eventsQuery.data?.warning && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900">
            {eventsQuery.data.warning}
          </div>
        )}

        {eventsQuery.isLoading ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
            Consultando eventos recentes em janelas paginadas…
          </div>
        ) : !eventsQuery.data || eventsQuery.data.items.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-500">
            Nenhum evento encontrado na janela consultada. Execute uma transferência, auditoria, atestação de lastro ou alteração de compliance para visualizar a trilha em tempo real.
          </div>
        ) : (
          <ol className="space-y-2.5">
            {eventsQuery.data.items.map((ev) => {
              const url = getExplorerTxUrl(chainId, ev.txHash);
              return (
                <li
                  key={ev.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/60 p-3.5 text-xs space-y-1"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${ev.badgeCls}`}
                      >
                        {ev.badge}
                      </span>
                      <strong className="text-slate-900">{ev.title}</strong>
                    </div>
                    <div className="flex items-center gap-2 font-mono text-[11px] text-slate-500">
                      <span>Bloco #{ev.blockNumber.toLocaleString("pt-BR")}</span>
                      <span>·</span>
                      <span>{formatTimestampPtBr(ev.timestamp)}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-slate-600">
                    <span>{ev.detail}</span>
                    {url ? (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-[11px] font-semibold text-indigo-700 hover:underline shrink-0"
                      >
                        {shortenHash(ev.txHash)} ↗
                      </a>
                    ) : (
                      <span className="font-mono text-[11px] text-slate-500 shrink-0">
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
