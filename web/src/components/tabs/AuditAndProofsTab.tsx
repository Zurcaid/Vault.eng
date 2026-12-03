"use client";

import { useCallback, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  encodeFunctionData,
  keccak256,
  parseEventLogs,
  stringToHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hash,
  type Log,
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
  ProtocolTimelockAbi,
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
import {
  PROTOCOL_COMBINED_ABI,
  decodeProtocolError,
} from "@/lib/errorDecoder";
import { fetchProtocolRawLogsPaginated } from "@/lib/eventLogs";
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
  type ScheduledGovernanceOpPayload,
} from "@/lib/protocol";
import { useAdvancedData } from "../PreferencesProvider";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

const ATTESTER_ROLE = keccak256(stringToHex("ATTESTER_ROLE"));
const GOVERNANCE_ROLE = keccak256(stringToHex("GOVERNANCE_ROLE"));
const RESERVE_VALIDITY_SECONDS = 30n * 86_400n;

const AUTO_PAUSE_REASON_LABELS: Readonly<
  Record<number, { simple: string; technical: string }>
> = {
  0: { simple: "Saudável", technical: "Saudável (NONE)" },
  1: { simple: "Déficit de Lastro", technical: "Déficit de Lastro (RESERVE_DEFICIT)" },
  2: { simple: "Atestação Expirada", technical: "Atestação Expirada (ATTESTATION_EXPIRED)" },
  3: { simple: "Sem Atestação", technical: "Sem Atestação (NO_ATTESTATION)" },
};

const BLOCKED_PROOF_REASON_SIMPLE: Readonly<Record<string, string>> = {
  SenderLockupActive: "Período de carência ativo no remetente",
  RecipientNotRegistered: "Carteira de destino sem cadastro KYC",
};

type ReservePreset = "HEALTHY_100" | "HEALTHY_120" | "DEFICIT_95";

interface CustodianAssetStatus {
  symbol: RegulatedTokenSymbol;
  tokenAddress: Address;
  accountRef: string;
  snapshotId: string;
  updatedAt: string;
  custodianReserveAtomic: string;
  onChainSupplyAtomic: string;
  attestedReserveAtomic: string;
  coverageBps: number;
  divergent: boolean;
  deficit: boolean;
  healthy: boolean;
  reasonCode: number;
  validUntil: string;
  paused: boolean;
  autoPauseEnabled: boolean;
  reportHash: Hash;
}

interface CustodianStatusResponse {
  ok: boolean;
  chainId: number;
  blockNumber?: string;
  custodianId?: string;
  custodianName?: string;
  snapshotId?: string;
  updatedAt?: string;
  assets?: CustodianAssetStatus[];
  message?: string;
  txHash?: Hash;
  explorerUrl?: string | null;
}

interface TimelineEventItem {
  id: string;
  blockNumber: bigint;
  logIndex: number;
  txHash: Hash;
  timestamp: bigint;
  badgeSimple: string;
  badgeTechnical: string;
  badgeCls: string;
  titleSimple: string;
  titleTechnical: string;
  detailSimple: string;
  detailTechnical: string;
}

const MAX_SAFE_COVERAGE_BPS = 99_999_900n; // Teto seguro: 999.999,00%

function formatCoveragePctPtBr(
  attestedReserve: bigint,
  currentSupply: bigint,
): {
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
  const cappedBps =
    rawBps > MAX_SAFE_COVERAGE_BPS ? MAX_SAFE_COVERAGE_BPS : rawBps;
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
  const { advancedData } = useAdvancedData();
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const deployment = getDeploymentForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const deployedBlock = getDeployedBlockForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [selectedToken, setSelectedToken] =
    useState<RegulatedTokenSymbol>("EURt");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);
  const [pendingUnpauseOp, setPendingUnpauseOp] =
    useState<ScheduledGovernanceOpPayload | null>(null);
  const [unpauseNowSec, setUnpauseNowSec] = useState<number>(() =>
    Math.floor(Date.now() / 1000),
  );

  // Paginação incremental da trilha de auditoria ("Carregar mais")
  const [extraLogs, setExtraLogs] = useState<Log<bigint, number, false>[]>([]);
  const [loadMoreCursor, setLoadMoreCursor] = useState<bigint | null>(null);
  const [hasMoreOverride, setHasMoreOverride] = useState<boolean | null>(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState(30);

  useEffect(() => {
    setFeedback(null);
    setPendingUnpauseOp(null);
  }, [chainId, executionMode, selectedToken]);

  useEffect(() => {
    if (!pendingUnpauseOp) return;
    const t = setInterval(() => setUnpauseNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, [pendingUnpauseOp]);

  useEffect(() => {
    setExtraLogs([]);
    setLoadMoreCursor(null);
    setHasMoreOverride(null);
    setLoadMoreError(null);
    setVisibleLimit(30);
  }, [chainId, refreshNonce]);

  const selectedTokenMeta =
    REGULATED_TOKENS.find((t) => t.symbol === selectedToken) ??
    REGULATED_TOKENS[0];
  const selectedTokenAddress = contracts[selectedTokenMeta.contractKey];

  const resolveTokenSymbolByAddress = useCallback(
    (addr: Address): string => {
      const lower = addr.toLowerCase();
      if (contracts.eurt?.toLowerCase() === lower) return "EURt";
      if (contracts.usdt?.toLowerCase() === lower) return "USDt";
      if (contracts.gbpt?.toLowerCase() === lower) return "GBPt";
      return shortenAddress(addr);
    },
    [contracts.eurt, contracts.usdt, contracts.gbpt],
  );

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
    retry: 2,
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
        const [
          health,
          report,
          autoPause,
          count,
          walletIsAttester,
          walletIsGovernance,
        ] = await Promise.all([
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

  // 1B. Leitura do Feed de Custodiante Simulado vs. Oferta On-Chain (/api/custodian)
  const custodianQuery = useQuery({
    queryKey: ["custodian-feed-status", chainId, refreshNonce],
    enabled: Boolean(isDeployed && contracts.reserveAttestation),
    refetchInterval: 20_000,
    retry: 1,
    queryFn: async (): Promise<CustodianStatusResponse | null> => {
      const res = await fetch(`/api/custodian?chainId=${chainId}`, {
        cache: "no-store",
      });
      if (!res.ok) return null;
      return (await res.json()) as CustodianStatusResponse;
    },
  });

  const protocolAddresses = [
    contracts.protocolTimelock,
    contracts.complianceEngine,
    contracts.secondaryMarket,
    contracts.identityRegistry,
    contracts.eurt,
    contracts.usdt,
    contracts.gbpt,
    contracts.reserveAttestation,
  ].filter((a): a is Address => Boolean(a));

  // 2. Feed Unificado de Eventos On-Chain (1 fila sequencial multi-contrato + catch-up do deploy)
  const eventsQuery = useQuery({
    queryKey: ["audit-events-feed-v2", chainId, refreshNonce],
    enabled: Boolean(
      isDeployed && publicClient && protocolAddresses.length > 0,
    ),
    staleTime: 15_000,
    retry: 2,
    queryFn: async () => {
      if (!publicClient || protocolAddresses.length === 0) return null;

      return fetchProtocolRawLogsPaginated({
        client: publicClient,
        addresses: protocolAddresses,
        deployedBlock,
        chunkSize: 10_000n,
        maxChunks: 5,
        includeGenesisWindow: true,
        genesisSpan: 35_000n,
      });
    },
  });

  // Converte logs brutos em itens tipados da timeline (com variantes simples + técnicas)
  const buildTimelineItems = useCallback(
    (rawLogs: Log<bigint, number, false>[]): TimelineEventItem[] => {
      const parsed = parseEventLogs({
        abi: PROTOCOL_COMBINED_ABI,
        logs: rawLogs,
        strict: false,
      });

      const fmtAddr = (addr: Address, technical: boolean) => {
        if (addr.toLowerCase() === zeroAddress) {
          return technical ? "Emissão (0x0000...0000)" : "Emissão Primária";
        }
        const d = resolveWalletDisplay(addr, demoWallets, {
          deployer: deployment.deployer,
          feeCollector: deployment.feeCollector,
          secondaryMarket: contracts.secondaryMarket,
        });
        if (!technical) {
          return d.tag ?? "Carteira externa";
        }
        return d.tag ? `${d.tag} (${d.short})` : d.short;
      };

      const items: TimelineEventItem[] = [];

      for (const ev of parsed) {
        const blockNumber = ev.blockNumber ?? 0n;
        const logIndex = ev.logIndex ?? 0;
        const txHash = (ev.transactionHash ?? "0x") as Hash;
        const args = ev.args as Record<string, unknown>;
        const ts =
          typeof args.timestamp === "bigint" ? args.timestamp : 0n;

        if (ev.eventName === "AutoPauseTriggered") {
          const token = args.token as Address;
          const sym = resolveTokenSymbolByAddress(token);
          const reasonNum = Number(args.reason ?? 0);
          const rLabel =
            AUTO_PAUSE_REASON_LABELS[reasonNum] ?? {
              simple: `Motivo #${reasonNum}`,
              technical: `Código #${reasonNum}`,
            };
          const supply = args.currentSupply as bigint;
          const reserveAmt = args.attestedReserve as bigint;
          const triggeredBy = args.triggeredBy as Address;

          items.push({
            id: `autopause-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Pausa Automática · ${sym}`,
            badgeTechnical: `AutoPauseTriggered · ${sym}`,
            badgeCls: "vault-btn-danger",
            titleSimple: `Pausa automática acionada em ${sym} (${rLabel.simple})`,
            titleTechnical: `Pausa automática acionada em ${sym} (${rLabel.technical})`,
            detailSimple: `Oferta: ${formatTokenAmount(supply)} ${sym} · Lastro: ${formatTokenAmount(reserveAmt)} ${sym} · Acionado por: ${fmtAddr(triggeredBy, false)}`,
            detailTechnical: `Oferta: ${formatTokenAmount(supply)} ${sym} · Lastro: ${formatTokenAmount(reserveAmt)} ${sym} · Disparado por: ${fmtAddr(triggeredBy, true)}`,
          });
          continue;
        }

        if (ev.eventName === "AutoPauseFailed") {
          const token = args.token as Address;
          const sym = resolveTokenSymbolByAddress(token);
          items.push({
            id: `autopause-failed-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Alerta Auto-Pausa · ${sym}`,
            badgeTechnical: `AutoPauseFailed · ${sym}`,
            badgeCls:
              "bg-warning-soft text-warning-text border border-warning-border",
            titleSimple: `Atestação gravada, mas auto-pausa falhou em ${sym}`,
            titleTechnical: `AutoPauseFailed em ${sym} (AUD8-01 mitigado — sem DoS)`,
            detailSimple:
              "A atestação de déficit foi persistida sem bloqueio; verifique a permissão PAUSER_ROLE.",
            detailTechnical:
              "try/catch evitou revert de publishAttestation() com PAUSER_ROLE revogada.",
          });
          continue;
        }

        if (ev.eventName === "CallScheduled" || ev.eventName === "CallExecuted") {
          const idHash = args.id as Hash;
          const target = args.target as Address;
          const isScheduled = ev.eventName === "CallScheduled";
          const delay = typeof args.delay === "bigint" ? args.delay : 0n;
          items.push({
            id: `${ev.eventName.toLowerCase()}-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: isScheduled ? "Governança Agendada" : "Governança Executada",
            badgeTechnical: `${ev.eventName} · Timelock`,
            badgeCls: isScheduled
              ? "bg-gold-soft text-gold border border-gold-border"
              : "bg-success-soft text-success-text border border-success-border",
            titleSimple: isScheduled
              ? "Alteração estrutural agendada no Timelock"
              : "Alteração estrutural executada via Timelock",
            titleTechnical: isScheduled
              ? `CallScheduled no ProtocolTimelock (delay ${delay.toString()}s)`
              : "CallExecuted no ProtocolTimelock",
            detailSimple: `Contrato alvo: ${resolveTokenSymbolByAddress(target)}`,
            detailTechnical: `opId: ${shortenHash(idHash)} · Alvo: ${shortenAddress(target)}`,
          });
          continue;
        }

        if (ev.eventName === "ReserveAttested") {
          const token = args.token as Address;
          const sym = resolveTokenSymbolByAddress(token);
          const attestedReserve = args.attestedReserve as bigint;
          const validUntil = args.validUntil as bigint;
          const auditor = args.auditor as Address;
          const reportHash = args.reportHash as Hash;

          items.push({
            id: `reserve-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Atestação de Lastro · ${sym}`,
            badgeTechnical: `ReserveAttested · ${sym}`,
            badgeCls: "bg-bronze-soft text-bronze border border-bronze-border",
            titleSimple: `Atestação de lastro publicada para ${sym}: ${formatTokenAmount(attestedReserve)} ${sym}`,
            titleTechnical: `Atestação de lastro publicada para ${sym}: ${formatTokenAmount(attestedReserve)} ${sym}`,
            detailSimple: `Validade até ${formatTimestampPtBr(validUntil)} · Auditor: ${fmtAddr(auditor, false)}`,
            detailTechnical: `Validade até ${formatTimestampPtBr(validUntil)} · Hash: ${shortenHash(reportHash)} · Auditor: ${fmtAddr(auditor, true)}`,
          });
          continue;
        }

        if (ev.eventName === "TransferAttemptBlocked") {
          const from = args.from as Address;
          const to = args.to as Address;
          const amount = args.amount as bigint;
          const mask = Number(args.failureMask ?? 0);
          const primaryCode = Number(args.primaryCode ?? 0);
          const codes = decodeFailureMask(mask);
          const reasons = codes
            .map((c) => COMPLIANCE_ERROR_CATALOG[c]?.titlePtBr ?? `Regra #${c}`)
            .join(" + ");

          items.push({
            id: `blocked-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: "Bloqueio Auditado",
            badgeTechnical: `TransferAttemptBlocked · ${toHexMask(mask)}`,
            badgeCls:
              "bg-danger-soft text-danger-text border border-danger-border",
            titleSimple: `Tentativa bloqueada registrada: ${fmtAddr(from, false)} → ${fmtAddr(to, false)}`,
            titleTechnical: `Tentativa bloqueada registrada: ${fmtAddr(from, true)} → ${fmtAddr(to, true)}`,
            detailSimple: `Valor: ${formatTokenAmount(amount)} · Motivo: ${reasons || `Regra #${primaryCode}`}`,
            detailTechnical: `Valor: ${formatTokenAmount(amount)} · Regras violadas: ${reasons || `Código #${primaryCode}`}`,
          });
          continue;
        }

        if (ev.eventName === "OfferSettled") {
          const offerId = args.offerId as bigint;
          const seller = args.seller as Address;
          const buyer = args.buyer as Address;
          const baseAmount = args.baseAmount as bigint;
          const grossPrice = args.grossPrice as bigint;
          const sellerFee = args.sellerFee as bigint;
          const buyerFee = args.buyerFee as bigint;

          items.push({
            id: `settled-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Liquidação DvP #${offerId.toString()}`,
            badgeTechnical: `OfferSettled · DvP #${offerId.toString()}`,
            badgeCls:
              "bg-success-soft text-success-text border border-success-border",
            titleSimple: `Liquidação atômica DvP: ${fmtAddr(seller, false)} ↔ ${fmtAddr(buyer, false)}`,
            titleTechnical: `Liquidação Atômica DvP: ${fmtAddr(seller, true)} ↔ ${fmtAddr(buyer, true)}`,
            detailSimple: `${formatTokenAmount(baseAmount)} EURt por ${formatTokenAmount(grossPrice)} USDt (taxas: ${formatTokenAmount(sellerFee + buyerFee)} USDt)`,
            detailTechnical: `${formatTokenAmount(baseAmount)} EURt por ${formatTokenAmount(grossPrice)} USDt (taxas: ${formatTokenAmount(sellerFee + buyerFee)} USDt)`,
          });
          continue;
        }

        if (ev.eventName === "OfferCreated") {
          const offerId = args.offerId as bigint;
          const seller = args.seller as Address;
          const baseToken = args.baseToken as Address;
          const quoteToken = args.quoteToken as Address;
          const baseAmount = args.baseAmount as bigint;
          const minPrice = args.minPrice as bigint;
          const baseSym = resolveTokenSymbolByAddress(baseToken);
          const quoteSym = resolveTokenSymbolByAddress(quoteToken);

          items.push({
            id: `offer-created-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Oferta #${offerId.toString()}`,
            badgeTechnical: `OfferCreated #${offerId.toString()}`,
            badgeCls: "bg-gold-soft text-gold border border-gold-border",
            titleSimple: `Nova oferta publicada por ${fmtAddr(seller, false)}`,
            titleTechnical: `Oferta #${offerId.toString()} criada por ${fmtAddr(seller, true)}`,
            detailSimple: `Lote: ${formatTokenAmount(baseAmount)} ${baseSym} · Preço mínimo: ${formatTokenAmount(minPrice)} ${quoteSym}`,
            detailTechnical: `Lote: ${formatTokenAmount(baseAmount)} ${baseSym} · Mínimo: ${formatTokenAmount(minPrice)} ${quoteSym}`,
          });
          continue;
        }

        if (ev.eventName === "BidSubmitted") {
          const bidId = args.bidId as bigint;
          const offerId = args.offerId as bigint;
          const buyer = args.buyer as Address;
          const grossPrice = args.grossPrice as bigint;

          items.push({
            id: `bid-submitted-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Proposta #${bidId.toString()}`,
            badgeTechnical: `BidSubmitted #${bidId.toString()}`,
            badgeCls: "bg-gold-soft text-gold border border-gold-border",
            titleSimple: `Proposta enviada por ${fmtAddr(buyer, false)} para Oferta #${offerId.toString()}`,
            titleTechnical: `Bid #${bidId.toString()} enviado por ${fmtAddr(buyer, true)} na Oferta #${offerId.toString()}`,
            detailSimple: `Valor proposto: ${formatTokenAmount(grossPrice)} USDt (em custódia)`,
            detailTechnical: `grossPrice: ${formatTokenAmount(grossPrice)} USDt`,
          });
          continue;
        }

        if (ev.eventName === "OfferCancelled") {
          const offerId = args.offerId as bigint;
          const seller = args.seller as Address;
          items.push({
            id: `offer-cancelled-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Oferta Cancelada #${offerId.toString()}`,
            badgeTechnical: `OfferCancelled #${offerId.toString()}`,
            badgeCls: "bg-elevated text-ink-secondary border border-subtle",
            titleSimple: `Oferta #${offerId.toString()} cancelada por ${fmtAddr(seller, false)}`,
            titleTechnical: `Oferta #${offerId.toString()} cancelada por ${fmtAddr(seller, true)}`,
            detailSimple: "Saldo devolvido da custódia ao vendedor.",
            detailTechnical: "Escrow liberado ao vendedor.",
          });
          continue;
        }

        if (ev.eventName === "IdentityRevoked") {
          const wallet = args.wallet as Address;
          const reason = String(args.reason ?? "");
          const revokedBy = args.revokedBy as Address;

          items.push({
            id: `revoked-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: "Carteira Revogada",
            badgeTechnical: "IdentityRevoked",
            badgeCls:
              "bg-danger-soft text-danger-text border border-danger-border",
            titleSimple: `Carteira revogada: ${fmtAddr(wallet, false)}`,
            titleTechnical: `Carteira revogada: ${fmtAddr(wallet, true)}`,
            detailSimple: `Ação executada por ${fmtAddr(revokedBy, false)}`,
            detailTechnical: `Motivo técnico: ${reason} · Por: ${fmtAddr(revokedBy, true)}`,
          });
          continue;
        }

        if (ev.eventName === "IdentityUpdated") {
          const wallet = args.wallet as Address;
          const jurisdiction = Number(args.jurisdiction ?? 0);
          const kycExpiresAt = args.kycExpiresAt as bigint;

          items.push({
            id: `updated-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: "Cadastro KYC Atualizado",
            badgeTechnical: "IdentityUpdated",
            badgeCls: "bg-gold-soft text-gold border border-gold-border",
            titleSimple: `Cadastro de conformidade atualizado: ${fmtAddr(wallet, false)}`,
            titleTechnical: `Identidade técnica atualizada: ${fmtAddr(wallet, true)}`,
            detailSimple: `Jurisdição: ${formatJurisdictionLabel(jurisdiction).replace(/\s*\(ISO\s*\d+\)/gi, "")} · Validade KYC até ${formatTimestampPtBr(kycExpiresAt)}`,
            detailTechnical: `Jurisdição: ${formatJurisdictionLabel(jurisdiction)} · KYC até ${formatTimestampPtBr(kycExpiresAt)}`,
          });
          continue;
        }

        if (ev.eventName === "ComplianceEngineUpgraded") {
          const version = args.version as bigint;
          const reason = String(args.reason ?? "");
          const newEngine = args.newEngine as Address;

          items.push({
            id: `upgraded-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: `Motor v${version.toString()}`,
            badgeTechnical: `ComplianceEngineUpgraded v${version.toString()}`,
            badgeCls: "bg-bronze-soft text-bronze border border-bronze-border",
            titleSimple: `Motor de Compliance atualizado para v${version.toString()}`,
            titleTechnical: `Motor de Compliance atualizado para v${version.toString()}`,
            detailSimple: `Motivo: ${reason}`,
            detailTechnical: `Motivo: ${reason} · Novo motor: ${shortenAddress(newEngine)}`,
          });
          continue;
        }

        if (ev.eventName === "Paused" || ev.eventName === "Unpaused") {
          const sym = resolveTokenSymbolByAddress(ev.address);
          const account = args.account as Address;
          const isPause = ev.eventName === "Paused";

          items.push({
            id: `${ev.eventName.toLowerCase()}-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: isPause ? `Pausa · ${sym}` : `Retomada · ${sym}`,
            badgeTechnical: `${ev.eventName} · ${sym}`,
            badgeCls: isPause
              ? "bg-danger-soft text-danger-text border border-danger-border"
              : "bg-success-soft text-success-text border border-success-border",
            titleSimple: isPause
              ? `Movimentações de ${sym} pausadas`
              : `Movimentações de ${sym} retomadas`,
            titleTechnical: isPause
              ? `Token ${sym} pausado on-chain`
              : `Token ${sym} despausado on-chain`,
            detailSimple: `Executado por: ${fmtAddr(account, false)}`,
            detailTechnical: `Executado por: ${fmtAddr(account, true)}`,
          });
          continue;
        }

        if (ev.eventName === "Transfer") {
          const from = args.from as Address;
          const to = args.to as Address;
          const value = args.value as bigint;
          const sym = resolveTokenSymbolByAddress(ev.address);
          const isMint = from.toLowerCase() === zeroAddress;
          const isBurn = to.toLowerCase() === zeroAddress;

          items.push({
            id: `transfer-${txHash}-${logIndex}`,
            blockNumber,
            logIndex,
            txHash,
            timestamp: ts,
            badgeSimple: isMint
              ? `Emissão · ${sym}`
              : isBurn
                ? `Resgate · ${sym}`
                : `Transferência · ${sym}`,
            badgeTechnical: `Transfer · ${sym}`,
            badgeCls: isMint
              ? "bg-bronze-soft text-bronze border border-bronze-border"
              : "bg-success-soft text-success-text border border-success-border",
            titleSimple: isMint
              ? `Emissão de ${formatTokenAmount(value)} ${sym} para ${fmtAddr(to, false)}`
              : `Transferência de ${formatTokenAmount(value)} ${sym}: ${fmtAddr(from, false)} → ${fmtAddr(to, false)}`,
            titleTechnical: isMint
              ? `Mint de ${formatTokenAmount(value)} ${sym} → ${fmtAddr(to, true)}`
              : `Transferência de ${formatTokenAmount(value)} ${sym}: ${fmtAddr(from, true)} → ${fmtAddr(to, true)}`,
            detailSimple: isMint
              ? "Emissão primária validada pelas regras de compliance."
              : "Transferência aprovada e liquidada com compliance válido.",
            detailTechnical: `Ativo: ${sym} (${shortenAddress(ev.address)}) · Valor: ${formatTokenAmount(value)} ${sym}`,
          });
        }
      }

      // Deduplica e ordena do mais recente para o mais antigo
      const seen = new Set<string>();
      const unique: TimelineEventItem[] = [];
      for (const item of items) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          unique.push(item);
        }
      }
      unique.sort((a, b) => {
        if (a.blockNumber !== b.blockNumber) {
          return a.blockNumber > b.blockNumber ? -1 : 1;
        }
        return b.logIndex - a.logIndex;
      });
      return unique;
    },
    [
      contracts.secondaryMarket,
      demoWallets,
      deployment.deployer,
      deployment.feeCollector,
      resolveTokenSymbolByAddress,
    ],
  );

  const combinedRawLogs = (() => {
    const base = eventsQuery.data?.logs ?? [];
    if (extraLogs.length === 0) return base;
    return [...base, ...extraLogs];
  })();

  const timelineItems = buildTimelineItems(combinedRawLogs);
  const visibleTimelineItems = timelineItems.slice(0, visibleLimit);
  const hasMoreToShowLocally = timelineItems.length > visibleLimit;
  const effectiveCursor = loadMoreCursor ?? eventsQuery.data?.nextBeforeBlock ?? null;
  const canLoadOlderBlocks =
    (hasMoreOverride ?? eventsQuery.data?.hasMoreHistory ?? false) &&
    effectiveCursor !== null;

  const handleLoadMoreEvents = async () => {
    if (hasMoreToShowLocally) {
      setVisibleLimit((prev) => prev + 30);
      return;
    }
    if (!publicClient || !canLoadOlderBlocks || effectiveCursor === null) return;

    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const older = await fetchProtocolRawLogsPaginated({
        client: publicClient,
        addresses: protocolAddresses,
        deployedBlock,
        toBlock: effectiveCursor,
        chunkSize: 10_000n,
        maxChunks: 5,
        includeGenesisWindow: false,
      });
      setExtraLogs((prev) => [...prev, ...older.logs]);
      setLoadMoreCursor(older.nextBeforeBlock);
      setHasMoreOverride(older.hasMoreHistory);
      setVisibleLimit((prev) => prev + 30);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao carregar mais eventos.";
      setLoadMoreError(msg);
    } finally {
      setIsLoadingMore(false);
    }
  };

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

  const refreshReserveAndFeed = async () => {
    // Atualiza imediatamente o painel de lastro/pausa antes de liberar o botão
    await Promise.all([governanceQuery.refetch(), custodianQuery.refetch()]);
    onRefreshGlobal();
    // Atualiza o feed de eventos em segundo plano sem travar os botões
    void eventsQuery.refetch();
  };

  const handleCustodianAction = async (
    mode: "update_mock" | "reconcile",
    preset?: ReservePreset,
  ) => {
    const key = mode === "reconcile" ? "custodian-reconcile" : `custodian-${preset ?? "mock"}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await fetch("/api/custodian", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chainId,
          token: selectedToken,
          mode,
          ...(preset ? { preset } : {}),
        }),
      });
      const data = (await res.json()) as CustodianStatusResponse;
      setFeedback({
        kind: data.ok ? "success" : "error",
        title: data.ok
          ? mode === "reconcile"
            ? `Reconciliação automática concluída (${selectedToken})`
            : `Saldo do custodiante simulado atualizado (${selectedToken})`
          : "Falha no serviço de custódia/reconciliação",
        message:
          data.message ??
          (data.ok ? "Operação concluída com sucesso." : "Erro ao processar reconciliação."),
        txHash: data.txHash ?? null,
        explorerUrl: data.explorerUrl ?? null,
      });
      await refreshReserveAndFeed();
    } catch (err) {
      setFeedback({
        kind: "error",
        title: "Erro de comunicação com o Custodiante",
        message: err instanceof Error ? err.message : "Falha inesperada.",
      });
    } finally {
      setBusyKey(null);
    }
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
          preset === "HEALTHY_120"
            ? "120"
            : preset === "DEFICIT_95"
              ? "95"
              : "100";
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
              ? `Atestação de déficit publicada pela carteira conectada. A pausa automática foi acionada em ${selectedToken}.`
              : `Atestação saudável publicada. Reatestar não despausa automaticamente; use o botão de despausa manual se ${selectedToken} estiver pausado.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      await refreshReserveAndFeed();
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
      if (pendingUnpauseOp) {
        // Etapa 2/2: executar operação já agendada no ProtocolTimelock
        if (isSandboxReady) {
          const res = await callSandboxExecute({
            chainId,
            action: "executeGovernanceOp",
            persona: "ADMIN",
            target: pendingUnpauseOp.target,
            data: pendingUnpauseOp.data,
            salt: pendingUnpauseOp.salt,
            summary: pendingUnpauseOp.summary,
          });
          if (res.ok) setPendingUnpauseOp(null);
          setFeedback({
            kind: res.ok ? "success" : "error",
            title: res.ok
              ? `${selectedToken} despausado via ProtocolTimelock!`
              : "Aguarde o fim do delay do Timelock",
            message: res.message,
            txHash: res.txHash,
            explorerUrl: res.explorerUrl,
            decodedError: res.decodedError,
            errorName: res.errorName,
          });
        } else if (isWalletReady && publicClient && contracts.protocolTimelock) {
          const txHash = await writeContractAsync({
            address: contracts.protocolTimelock,
            abi: ProtocolTimelockAbi,
            functionName: "execute",
            args: [
              pendingUnpauseOp.target,
              0n,
              pendingUnpauseOp.data,
              zeroHash,
              pendingUnpauseOp.salt,
            ],
            chainId,
          });
          await publicClient.waitForTransactionReceipt({ hash: txHash });
          setPendingUnpauseOp(null);
          setFeedback({
            kind: "success",
            title: `${selectedToken} despausado via ProtocolTimelock!`,
            message: `Ciclo institucional concluído: movimentações de ${selectedToken} restauradas após delay do Timelock.`,
            txHash,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
          });
        }
        await refreshReserveAndFeed();
        return;
      }

      // Etapa 1/2: agendar unpause() no ProtocolTimelock
      if (isSandboxReady) {
        const res = await callSandboxExecute({
          chainId,
          action: "togglePause",
          persona: "ADMIN",
          token: selectedToken,
          paused: false,
        });
        if (res.ok && res.governanceOp) {
          setPendingUnpauseOp(res.governanceOp);
          setUnpauseNowSec(Math.floor(Date.now() / 1000));
        }
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? `Despausa de ${selectedToken} agendada no Timelock`
            : "Falha ao agendar despausa",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (isWalletReady && publicClient && contracts.protocolTimelock) {
        const data = encodeFunctionData({
          abi: RegulatedTokenAbi,
          functionName: "unpause",
        });
        const minDelay = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getMinDelay",
        });
        const salt = keccak256(
          stringToHex(`VAULT_AUDIT_UNPAUSE_${selectedToken}_${Date.now()}`),
        );
        const operationId = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "hashOperation",
          args: [selectedTokenAddress, 0n, data, zeroHash, salt],
        });
        const txHash = await writeContractAsync({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "schedule",
          args: [selectedTokenAddress, 0n, data, zeroHash, salt, minDelay],
          chainId,
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        const readyTs = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getTimestamp",
          args: [operationId],
        });
        setPendingUnpauseOp({
          operationId,
          target: selectedTokenAddress,
          data,
          salt,
          minDelay: Number(minDelay),
          readyAt: Number(readyTs),
          summary: `Retomar negociação de ${selectedToken} (unpause via Timelock)`,
          token: selectedToken,
          scheduleTxHash: txHash,
        });
        setUnpauseNowSec(Math.floor(Date.now() / 1000));
        setFeedback({
          kind: "success",
          title: `Despausa de ${selectedToken} agendada no Timelock`,
          message: `Aguarde ${minDelay.toString()}s e clique em "Executar Despausa no Timelock".`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      await refreshReserveAndFeed();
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
            ? `Verificação de lastro (Watchdog) concluída em ${selectedToken}`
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
          title: `Watchdog executado em ${selectedToken}`,
          message:
            "Verificação de reservas confirmada na rede pela carteira conectada.",
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      await refreshReserveAndFeed();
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

  const contractEntries: {
    labelSimple: string;
    labelTechnical: string;
    address: Address | null;
  }[] = [
    {
      labelSimple: "Governança com Atraso (Timelock)",
      labelTechnical: "ProtocolTimelock",
      address: contracts.protocolTimelock,
    },
    {
      labelSimple: "Registro de Identidades (KYC)",
      labelTechnical: "IdentityRegistry",
      address: contracts.identityRegistry,
    },
    {
      labelSimple: "Motor de Compliance",
      labelTechnical: "ComplianceEngine",
      address: contracts.complianceEngine,
    },
    {
      labelSimple: "Euro Tokenizado (EURt)",
      labelTechnical: "EURt (RegulatedToken)",
      address: contracts.eurt,
    },
    {
      labelSimple: "Dólar Tokenizado (USDt)",
      labelTechnical: "USDt (RegulatedToken)",
      address: contracts.usdt,
    },
    {
      labelSimple: "Libra Tokenizada (GBPt)",
      labelTechnical: "GBPt (RegulatedToken)",
      address: contracts.gbpt,
    },
    {
      labelSimple: "Mercado Secundário (DvP)",
      labelTechnical: "SecondaryMarket",
      address: contracts.secondaryMarket,
    },
    {
      labelSimple: "Módulo de Prova de Lastro",
      labelTechnical: "ReserveAttestation",
      address: reserveAddr ?? null,
    },
  ];

  const selectedCustodianAsset =
    custodianQuery.data?.assets?.find((a) => a.symbol === selectedToken) ?? null;
  const unpauseRemainingSec = pendingUnpauseOp
    ? Math.max(0, pendingUnpauseOp.readyAt - unpauseNowSec)
    : 0;

  // Determina badge e paleta de saúde do lastro
  const coverage = reserve
    ? formatCoveragePctPtBr(reserve.attestedReserve, reserve.currentSupply)
    : { pctNumber: 0, label: "0,00%" };

  let healthBadgeText = "PRONTO";
  let healthBadgeCls = "bg-gold-soft text-gold border border-gold-border";
  let barFillCls = "bg-success";
  if (reserveConnected && reserve) {
    const validLabel =
      coverage.pctNumber > 100
        ? `LASTRO VÁLIDO (${coverage.label})`
        : "LASTRO 100% VÁLIDO";

    if (reserve.healthy && !reserve.tokenPaused) {
      healthBadgeText = validLabel;
      healthBadgeCls =
        "bg-success-soft text-success-text border border-success-border";
      barFillCls = "bg-success";
    } else if (reserve.healthy && reserve.tokenPaused) {
      healthBadgeText = `${validLabel} · PAUSADO (AGUARDA RETOMADA MANUAL)`;
      healthBadgeCls =
        "bg-warning-soft text-warning-text border border-warning-border";
      barFillCls = "bg-success";
    } else if (reserve.reason === 1) {
      healthBadgeText = reserve.tokenPaused
        ? "DÉFICIT — ATIVO PAUSADO AUTOMATICAMENTE"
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

  // Largura visual da barra (escala 0..125% mapeada para 0..100% da barra, marca 100% em 80%)
  const barWidthPct = Math.max(
    0,
    Math.min(100, (coverage.pctNumber / 125) * 100),
  );

  return (
    <div className="space-y-6">
      {/* ===================================================================== */}
      {/* 1. GOVERNANÇA & CONTRATOS VERIFICADOS + PROVA DE LASTRO               */}
      {/* ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Card de Governança e Contratos */}
        <section className="lg:col-span-6 vault-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
                Governança &amp; Módulos do Protocolo
              </h2>
              <p className="text-sm text-ink-secondary mt-0.5">
                {advancedData ? (
                  <>
                    Parâmetros lidos ao vivo da rede · Bloco de deploy:{" "}
                    <span className="font-mono font-semibold text-ink">
                      {deployedBlock !== null
                        ? `#${deployedBlock.toLocaleString("pt-BR")}`
                        : "—"}
                    </span>
                  </>
                ) : (
                  "Parâmetros de governança e módulos regulatórios verificados ao vivo"
                )}
              </p>
            </div>
            {advancedData && (
              <span className="rounded-full bg-gold-soft border border-gold-border px-3 py-1 font-mono text-xs font-semibold text-gold">
                engineVersion: v{gov?.engineVersion?.toString() ?? "1"}
              </span>
            )}
          </div>

          {/* KPIs de Governança */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
            <div className="vault-card-elevated rounded-xl p-4">
              <div className="text-xs text-ink-secondary">
                Teto de Concentração
              </div>
              <div className="mt-1 font-mono text-base font-bold text-ink">
                {formatBpsPercentPtBr(gov?.maxConcentrationBps ?? 2000)}
              </div>
            </div>
            <div className="vault-card-elevated rounded-xl p-4">
              <div className="text-xs text-ink-secondary">
                Taxas Mercado (V / C / P)
              </div>
              <div className="mt-1 font-mono text-base font-bold text-ink">
                {gov
                  ? advancedData
                    ? `${gov.feeConfig.sellerFeeBps} / ${gov.feeConfig.buyerFeeBps} / ${gov.feeConfig.primaryFeeBps} bps`
                    : `${formatBpsPercentPtBr(gov.feeConfig.sellerFeeBps)} / ${formatBpsPercentPtBr(gov.feeConfig.buyerFeeBps)}`
                  : advancedData
                    ? "50 / 50 / 50 bps"
                    : "0,50% / 0,50%"}
              </div>
            </div>
            <div className="vault-card-elevated rounded-xl p-4">
              <div className="text-xs text-ink-secondary">Oferta EURt</div>
              <div className="mt-1 font-mono text-base font-bold text-ink">
                {formatTokenAmount(gov?.eurtTotalSupply)} EURt
              </div>
            </div>
          </div>

          {/* Tabela de Módulos / Contratos */}
          <div className="divide-y divide-subtle rounded-xl border border-subtle overflow-hidden text-sm bg-elevated-soft/70">
            {contractEntries.map((item) => {
              const url = item.address
                ? getExplorerAddressUrl(chainId, item.address)
                : null;
              return (
                <div
                  key={item.labelTechnical}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-surface-solid/60 transition-colors"
                >
                  <span className="font-semibold text-ink">
                    {advancedData ? item.labelTechnical : item.labelSimple}
                  </span>
                  {item.address ? (
                    advancedData ? (
                      <div className="flex items-center gap-2 font-mono text-xs">
                        <span className="text-ink-secondary break-all">
                          {item.address}
                        </span>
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
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-success-soft border border-success-border px-2.5 py-0.5 text-xs font-semibold text-success-text">
                        <span className="h-1.5 w-1.5 rounded-full bg-success" />
                        Verificado
                      </span>
                    )
                  ) : (
                    <span className="text-xs text-ink-muted">
                      Não acoplado (opcional)
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {/* Papéis Segregados (RBAC + Admin 2-Step + Timelock) */}
          {deployment.roles && (
            <div className="vault-card-elevated rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-ink uppercase tracking-[0.06em]">
                  Segregação de Papéis Operacionais
                </span>
                <span className="rounded-full bg-gold-soft border border-gold-border px-2.5 py-0.5 font-mono text-[11px] font-semibold text-gold">
                  Admin 2-Step 48h · Timelock {deployment.timelockMinDelay ?? 15}s
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  { label: "Admin (2-Step)", addr: deployment.roles.admin },
                  { label: "Compliance (KYC)", addr: deployment.roles.compliance },
                  { label: "Emissor (Mint/Burn)", addr: deployment.roles.issuer },
                  { label: "Governança / Pauser", addr: deployment.roles.governance },
                  { label: "Auditor (Attester)", addr: deployment.roles.attester },
                  { label: "Tesouraria (Fees)", addr: deployment.feeCollector },
                ].map((r) => (
                  <div
                    key={r.label}
                    className="flex items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated-soft/60 px-2.5 py-1.5"
                  >
                    <span className="font-semibold text-ink-secondary">{r.label}</span>
                    {r.addr ? (
                      advancedData ? (
                        <a
                          href={getExplorerAddressUrl(chainId, r.addr) ?? "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="font-mono text-gold hover:underline"
                        >
                          {shortenAddress(r.addr)} ↗
                        </a>
                      ) : (
                        <span className="text-success-text font-semibold">Segregado ✓</span>
                      )
                    ) : (
                      <span className="text-ink-muted">—</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Card Evoluído: Prova de Lastro + Pausa Automática */}
        <section className="lg:col-span-6 vault-card rounded-2xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
                {advancedData ? (
                  <>
                    Prova de Lastro (
                    <code className="font-mono text-base">
                      ReserveAttestation
                    </code>{" "}
                    + Pausa Automática)
                  </>
                ) : (
                  "Prova de Lastro & Pausa Automática"
                )}
              </h2>
              <p className="text-sm text-ink-secondary mt-0.5">
                {advancedData ? (
                  <>
                    Leitura ao vivo via{" "}
                    <code className="font-mono text-ink">
                      getReserveHealth()
                    </code>{" "}
                    e{" "}
                    <code className="font-mono text-ink">
                      getLatestAttestation()
                    </code>
                  </>
                ) : (
                  "Monitoramento contínuo de cobertura de reservas com trava emergencial"
                )}
              </p>
            </div>

            {/* Seletor EURt / USDt / GBPt */}
            <div className="inline-flex rounded-xl border border-subtle bg-elevated-soft p-1 text-sm">
              {REGULATED_TOKENS.map((t) => (
                <button
                  key={t.symbol}
                  type="button"
                  onClick={() => setSelectedToken(t.symbol)}
                  className={`rounded-lg px-3.5 py-2 font-mono font-semibold transition cursor-pointer min-h-[38px] ${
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
              className={`inline-flex items-center rounded-full px-3.5 py-1 text-xs font-bold tracking-wide ${healthBadgeCls}`}
            >
              {healthBadgeText}
            </span>
            {reserveConnected && reserve && (
              <span className="text-xs sm:text-sm font-medium text-ink-secondary">
                Auto-Pausa:{" "}
                <strong
                  className={
                    reserve.autoPauseEnabled
                      ? "text-success-text"
                      : "text-warning-text"
                  }
                >
                  {reserve.autoPauseEnabled ? "ATIVA" : "INATIVA"}
                </strong>{" "}
                · Relatório{" "}
                <span className="font-mono">
                  #{reserve.reportCount.toString()}
                </span>
              </span>
            )}
          </div>

          {governanceQuery.isError ? (
            <div className="rounded-xl border border-danger-border bg-danger-soft p-4 text-sm text-danger-text flex flex-wrap items-center justify-between gap-3">
              <span>
                Não foi possível ler o estado atual do lastro na rede.
              </span>
              <button
                type="button"
                onClick={() => governanceQuery.refetch()}
                className="vault-btn-secondary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                Tentar novamente
              </button>
            </div>
          ) : !reserveConnected ? (
            <div className="rounded-xl border border-gold-border bg-gold-soft p-4 text-sm text-ink space-y-2">
              <p className="font-semibold text-gold">
                Módulo de Prova de Lastro ainda não acoplado nesta rede
              </p>
              <p className="leading-relaxed text-ink-secondary">
                O protocolo suporta acoplamento posterior do módulo de Prova de
                Lastro para bloqueio preventivo de emissão e pausa automática em
                déficit ou expiração.
              </p>
            </div>
          ) : reserve ? (
            <div className="space-y-4 text-sm">
              {/* Índice de Cobertura + Barra Comparativa Lastro vs. Oferta */}
              <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-3.5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <div className="text-xs text-ink-secondary">
                      Índice de Cobertura ({selectedToken})
                    </div>
                    <div
                      className={`text-3xl font-mono font-bold mt-0.5 ${
                        coverage.pctNumber >= 100
                          ? "text-success-text"
                          : "text-danger-text"
                      }`}
                    >
                      {coverage.label}
                    </div>
                  </div>
                  <div className="text-right font-mono text-xs sm:text-sm text-ink-secondary space-y-1">
                    <div>
                      Lastro:{" "}
                      <strong className="text-ink">
                        {formatTokenAmount(reserve.attestedReserve)}{" "}
                        {selectedToken}
                      </strong>
                    </div>
                    <div>
                      Oferta Circulante:{" "}
                      <strong className="text-ink">
                        {formatTokenAmount(reserve.currentSupply)}{" "}
                        {selectedToken}
                      </strong>
                    </div>
                  </div>
                </div>

                {/* Barra comparativa (marca de 100% posicionada em 80% da barra -> escala 0..125%) */}
                <div className="relative h-3.5 w-full overflow-hidden rounded-full bg-elevated border border-subtle">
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
                <div className="flex items-center justify-between text-xs text-ink-muted font-mono">
                  <span>0%</span>
                  <span className="font-semibold text-ink-secondary">
                    100% (Lastro 1:1)
                  </span>
                  <span>125%</span>
                </div>
              </div>

              {/* Metadados da Última Atestação (Zero PII) */}
              <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="vault-card-elevated rounded-xl p-3.5">
                  <dt className="text-xs text-ink-secondary">
                    Validade da Atestação
                  </dt>
                  <dd className="font-mono text-sm font-semibold text-ink mt-1">
                    {reserve.validUntil > 0n
                      ? formatTimestampPtBr(reserve.validUntil)
                      : "—"}
                  </dd>
                </div>
                <div className="vault-card-elevated rounded-xl p-3.5">
                  <dt className="text-xs text-ink-secondary">
                    Estado do Ativo ({selectedToken})
                  </dt>
                  <dd
                    className={`text-sm font-semibold mt-1 ${
                      reserve.tokenPaused
                        ? "text-danger-text"
                        : "text-success-text"
                    }`}
                  >
                    {reserve.tokenPaused
                      ? "PAUSADO (transferências bloqueadas)"
                      : "ATIVO (operações normais)"}
                  </dd>
                </div>
                {advancedData && (
                  <div className="vault-card-elevated rounded-xl p-3.5 sm:col-span-2">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-xs text-ink-secondary">
                        Hash do Relatório Técnico (Zero PII) · Auditor
                      </dt>
                      <button
                        type="button"
                        onClick={() => handleCopyReportHash(reserve.reportHash)}
                        className="vault-btn-secondary rounded-md px-3 py-1 text-xs font-semibold cursor-pointer"
                      >
                        {copiedHash ? "Copiado ✓" : "Copiar hash"}
                      </button>
                    </div>
                    <dd
                      title={reserve.reportHash}
                      className="font-mono text-xs text-ink mt-1.5 break-all"
                    >
                      {shortenHash(reserve.reportHash)} · Auditor:{" "}
                      {shortenAddress(reserve.auditor)}
                    </dd>
                  </div>
                )}
              </dl>

              {/* Controles Interativos de Demonstração */}
              <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-base font-semibold text-ink">
                    Controles de Prova de Lastro &amp; Watchdog
                  </span>
                  <span className="text-xs text-ink-muted">
                    {isSandboxReady
                      ? advancedData
                        ? `Sandbox ativo (Atestação: ADMIN · Watchdog: ${sandboxPersona})`
                        : "Sandbox pronto (operações automáticas em testnet)"
                      : isWalletReady
                        ? "Carteira conectada"
                        : "Modo leitura — ative o Sandbox ou conecte sua carteira"}
                  </span>
                </div>

                {/* Destaque para Recuperação Institucional Manual quando pausado + saudável */}
                {reserve.tokenPaused && reserve.healthy && (
                  <div className="rounded-xl border border-success-border bg-success-soft p-4 space-y-3">
                    <p className="text-sm text-ink font-semibold">
                      Lastro restabelecido! Retomada exige confirmação manual da governança.
                    </p>
                    <p className="text-sm text-ink-secondary leading-relaxed">
                      {advancedData ? (
                        <>
                          O contrato{" "}
                          <code className="font-mono text-ink">
                            ReserveAttestation
                          </code>{" "}
                          jamais chama{" "}
                          <code className="font-mono text-ink">unpause()</code>{" "}
                          automaticamente. Confirme abaixo para liberar
                          novamente transferências e o mercado secundário.
                        </>
                      ) : (
                        "Por segurança institucional, a reatestação não reativa o ativo automaticamente. Confirme abaixo para liberar novamente transferências e negociações."
                      )}
                    </p>
                    <button
                      type="button"
                      disabled={
                        !canManualUnpause ||
                        busyKey !== null ||
                        (Boolean(pendingUnpauseOp) && unpauseRemainingSec > 0)
                      }
                      onClick={handleManualUnpause}
                      className="vault-btn-success w-full min-h-[44px] rounded-xl px-5 py-3 text-sm font-bold disabled:opacity-45 cursor-pointer"
                    >
                      {busyKey === "manual-unpause"
                        ? "Processando no Timelock…"
                        : pendingUnpauseOp
                          ? unpauseRemainingSec > 0
                            ? `Aguardando Timelock (${unpauseRemainingSec}s)…`
                            : `Executar Despausa de ${selectedToken} no Timelock`
                          : `Agendar Despausa de ${selectedToken} (Timelock)`}
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("DEFICIT_95")}
                    className="vault-btn-danger min-h-[44px] rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-DEFICIT_95"
                      ? "Simulando déficit…"
                      : "Simular Déficit (95%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("HEALTHY_100")}
                    className="min-h-[44px] rounded-xl border border-success-border bg-success-soft px-4 py-3 text-sm font-semibold text-success-text hover:opacity-85 disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-HEALTHY_100"
                      ? "Reatestando 100%…"
                      : "Reatestar Lastro (100%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canPublishAttestation || busyKey !== null}
                    onClick={() => handlePublishPreset("HEALTHY_120")}
                    className="min-h-[44px] rounded-xl border border-gold-border bg-gold-soft px-4 py-3 text-sm font-semibold text-gold hover:border-active disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "attest-HEALTHY_120"
                      ? "Reatestando 120%…"
                      : "Reatestar com Folga (120%)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canRunWatchdog || busyKey !== null}
                    onClick={handleWatchdog}
                    className="vault-btn-secondary min-h-[44px] rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === "watchdog"
                      ? "Executando watchdog…"
                      : advancedData
                        ? "Executar Watchdog (checkAndEnforceReserve)"
                        : "Executar Watchdog de Lastro"}
                  </button>

                  {/* Botão dedicado de Despausa Manual via Timelock */}
                  {reserve.tokenPaused && !reserve.healthy && (
                    <button
                      type="button"
                      disabled={
                        !canManualUnpause ||
                        busyKey !== null ||
                        (Boolean(pendingUnpauseOp) && unpauseRemainingSec > 0)
                      }
                      onClick={handleManualUnpause}
                      className="sm:col-span-2 vault-btn-warning min-h-[44px] rounded-xl px-4 py-3 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                    >
                      {busyKey === "manual-unpause"
                        ? "Processando no Timelock…"
                        : pendingUnpauseOp
                          ? unpauseRemainingSec > 0
                            ? `Aguardando Timelock (${unpauseRemainingSec}s)…`
                            : `Executar Despausa de ${selectedToken} no Timelock`
                          : `Agendar Despausa de ${selectedToken} (Timelock)`}
                    </button>
                  )}
                </div>

                {/* Serviço Automatizado de Custódia & Reconciliação (Custodiante Simulado → On-Chain) */}
                {selectedCustodianAsset && (
                  <div className="pt-4 border-t border-subtle space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-sm font-bold text-ink">
                          Feed do Custodiante Simulado → Reconciliação Automática
                        </span>
                        <div className="text-xs text-ink-muted">
                          {custodianQuery.data?.custodianName ??
                            "Vault Institutional Custody"}{" "}
                          · Conta{" "}
                          <span className="font-mono text-ink-secondary">
                            {selectedCustodianAsset.accountRef}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-bold border ${
                          selectedCustodianAsset.deficit
                            ? "bg-danger-soft text-danger-text border-danger-border"
                            : selectedCustodianAsset.divergent
                              ? "bg-warning-soft text-warning-text border-warning-border"
                              : "bg-success-soft text-success-text border-success-border"
                        }`}
                      >
                        {selectedCustodianAsset.deficit
                          ? "DÉFICIT NO CUSTODIANTE"
                          : selectedCustodianAsset.divergent
                            ? "DIVERGENTE DO ON-CHAIN"
                            : "SINCRONIZADO"}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                      <div className="rounded-lg border border-subtle bg-elevated-soft/70 p-2.5">
                        <div className="font-sans text-ink-muted">Custodiante</div>
                        <div className="font-bold text-ink mt-0.5">
                          {formatTokenAmount(
                            BigInt(selectedCustodianAsset.custodianReserveAtomic),
                          )}{" "}
                          {selectedToken}
                        </div>
                      </div>
                      <div className="rounded-lg border border-subtle bg-elevated-soft/70 p-2.5">
                        <div className="font-sans text-ink-muted">Oferta On-Chain</div>
                        <div className="font-bold text-ink mt-0.5">
                          {formatTokenAmount(
                            BigInt(selectedCustodianAsset.onChainSupplyAtomic),
                          )}{" "}
                          {selectedToken}
                        </div>
                      </div>
                      <div className="rounded-lg border border-subtle bg-elevated-soft/70 p-2.5">
                        <div className="font-sans text-ink-muted">Atestado</div>
                        <div className="font-bold text-ink mt-0.5">
                          {formatTokenAmount(
                            BigInt(selectedCustodianAsset.attestedReserveAtomic),
                          )}{" "}
                          {selectedToken}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handleCustodianAction("update_mock", "DEFICIT_95")}
                        className="vault-btn-secondary min-h-[34px] rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                      >
                        Simular Saída Custodiante (95%)
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handleCustodianAction("update_mock", "HEALTHY_100")}
                        className="vault-btn-secondary min-h-[34px] rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                      >
                        Repor Custódia (100%)
                      </button>
                      <button
                        type="button"
                        disabled={!isSandboxReady || busyKey !== null}
                        onClick={() => handleCustodianAction("reconcile")}
                        className="vault-btn-gold min-h-[36px] rounded-lg px-4 py-1.5 text-xs font-bold disabled:opacity-45 cursor-pointer"
                      >
                        {busyKey === "custodian-reconcile"
                          ? "Reconciliando on-chain…"
                          : "Executar Ciclo de Reconciliação (Custodiante → On-Chain)"}
                      </button>
                    </div>
                  </div>
                )}

                <p className="text-xs sm:text-sm text-ink-secondary leading-relaxed">
                  <strong className="text-ink">Ciclo seguro:</strong> Simular
                  déficit pausa{" "}
                  <strong className="font-mono text-ink">
                    {selectedToken}
                  </strong>{" "}
                  imediatamente. Reatestar em 100% ou 120% restaura o índice,
                  mas <strong className="text-ink">não despausa</strong> até a
                  confirmação humana da governança
                  {advancedData && (
                    <>
                      {" "}
                      (<code className="font-mono text-ink">GOVERNANCE_ROLE</code>)
                    </>
                  )}
                  .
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
            <div className="space-y-3 animate-pulse">
              <div className="h-24 rounded-xl bg-elevated-soft border border-subtle" />
              <div className="grid grid-cols-2 gap-3">
                <div className="h-16 rounded-xl bg-elevated-soft border border-subtle" />
                <div className="h-16 rounded-xl bg-elevated-soft border border-subtle" />
              </div>
            </div>
          )}
        </section>
      </div>

      {/* ===================================================================== */}
      {/* 2. PROVAS ON-CHAIN OFICIAIS (proofs & blockedProofs)                  */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div>
          <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
            Provas Oficiais Registradas na Rede
          </h2>
          <p className="text-sm text-ink-secondary mt-0.5">
            {advancedData ? (
              <>
                Evidências criptográficas de operações aprovadas, trilha
                auditável M1, liquidação DvP e transações revertidas on-chain (
                <code className="font-mono text-ink">status = 0</code>).
              </>
            ) : (
              "Evidências auditáveis de transferências aprovadas, liquidação DvP e bloqueios aplicados automaticamente pelo protocolo."
            )}
          </p>
        </div>

        {!deployment.proofs && !deployment.blockedProofs ? (
          <div className="rounded-xl border border-dashed border-strong bg-elevated-soft p-5 text-sm text-ink-secondary">
            Nenhuma prova oficial sincronizada para esta rede ainda.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            {/* Provas de Execução (P2P, M1, DvP e Oferta Aberta Demo) com hashes e links Basescan */}
            {deployment.proofs && (
              <>
                <div className="rounded-xl border border-success-border bg-success-soft p-4.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Prova 1 · Transferência P2P Aprovada
                    </span>
                    <span className="vault-btn-success rounded-full px-3 py-0.5 text-xs font-bold">
                      {advancedData ? "SUCCESS (status = 1)" : "APROVADA"}
                    </span>
                  </div>
                  <p className="text-ink-secondary leading-relaxed">
                    <span className="font-mono font-semibold text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof1P2P.amount),
                      )}{" "}
                      EURt
                    </span>{" "}
                    enviados de W1 para W2 com compliance 100% válido.
                  </p>
                  {deployment.proofs.proof1P2P.txHash && (
                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs pt-1">
                      {advancedData && (
                        <span className="text-ink">
                          Tx: {shortenHash(deployment.proofs.proof1P2P.txHash)}
                          {deployment.proofs.proof1P2P.blockNumber
                            ? ` · Bloco #${deployment.proofs.proof1P2P.blockNumber.toLocaleString("pt-BR")}`
                            : ""}
                        </span>
                      )}
                      {(deployment.proofs.proof1P2P.explorerUrl ??
                        getExplorerTxUrl(chainId, deployment.proofs.proof1P2P.txHash)) && (
                        <a
                          href={
                            (deployment.proofs.proof1P2P.explorerUrl ??
                              getExplorerTxUrl(chainId, deployment.proofs.proof1P2P.txHash))!
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="font-sans font-semibold text-success-text underline hover:opacity-80"
                        >
                          {advancedData ? "Ver no explorador ↗" : "Ver comprovante público ↗"}
                        </a>
                      )}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-warning-border bg-warning-soft p-4.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Prova 2 · Auditoria Multi-Falha M1
                    </span>
                    <span className="vault-btn-warning rounded-full px-3 py-0.5 text-xs font-bold font-mono">
                      {advancedData
                        ? deployment.proofs.proof2AuditM1.failureMaskHex
                        : "2 regras"}
                    </span>
                  </div>
                  <p className="text-ink-secondary leading-relaxed">
                    {advancedData ? (
                      <>
                        Evento{" "}
                        <code className="font-mono text-ink">
                          TransferAttemptBlocked
                        </code>{" "}
                        gravado para W6 → W8 (500 EURt): Carência + Concentração
                        (máx.{" "}
                      </>
                    ) : (
                      <>
                        Bloqueio auditado para W6 → W8 (500 EURt): Carência ativa
                        + Limite de concentração (máx.{" "}
                      </>
                    )}
                    <span className="font-mono font-semibold text-ink">
                      {formatTokenAmount(
                        BigInt(deployment.proofs.proof2AuditM1.maxAllowedAmount),
                      )}{" "}
                      EURt
                    </span>
                    ).
                  </p>
                  {deployment.proofs.proof2AuditM1.txHash && (
                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs pt-1">
                      {advancedData && (
                        <span className="text-ink">
                          Tx: {shortenHash(deployment.proofs.proof2AuditM1.txHash)}
                          {deployment.proofs.proof2AuditM1.blockNumber
                            ? ` · Bloco #${deployment.proofs.proof2AuditM1.blockNumber.toLocaleString("pt-BR")}`
                            : ""}
                        </span>
                      )}
                      {(deployment.proofs.proof2AuditM1.explorerUrl ??
                        getExplorerTxUrl(chainId, deployment.proofs.proof2AuditM1.txHash)) && (
                        <a
                          href={
                            (deployment.proofs.proof2AuditM1.explorerUrl ??
                              getExplorerTxUrl(chainId, deployment.proofs.proof2AuditM1.txHash))!
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="font-sans font-semibold text-warning-text underline hover:opacity-80"
                        >
                          {advancedData ? "Ver no explorador ↗" : "Ver comprovante público ↗"}
                        </a>
                      )}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-gold-border bg-gold-soft p-4.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-ink">
                      Prova 3 · Liquidação Atômica DvP (Oferta #
                      {deployment.proofs.proof3DvP.offerId} / Proposta #
                      {deployment.proofs.proof3DvP.bidId})
                    </span>
                    <span className="vault-btn-gold rounded-full px-3 py-0.5 text-xs font-bold">
                      {advancedData ? "SETTLED DvP" : "LIQUIDADA DvP"}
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
                  <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
                    {deployment.proofs.proof3DvP.txHash && (
                      <a
                        href={
                          (deployment.proofs.proof3DvP.explorerUrl ??
                            getExplorerTxUrl(chainId, deployment.proofs.proof3DvP.txHash)) ?? "#"
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="font-semibold text-gold underline hover:opacity-80"
                      >
                        {advancedData
                          ? `acceptBid (${shortenHash(deployment.proofs.proof3DvP.txHash)}) ↗`
                          : "Comprovante da liquidação DvP ↗"}
                      </a>
                    )}
                    {advancedData && deployment.proofs.proof3DvP.createOfferTx?.txHash && (
                      <a
                        href={
                          (deployment.proofs.proof3DvP.createOfferTx.explorerUrl ??
                            getExplorerTxUrl(
                              chainId,
                              deployment.proofs.proof3DvP.createOfferTx.txHash,
                            )) ?? "#"
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-ink-secondary underline hover:text-ink"
                      >
                        createOffer ↗
                      </a>
                    )}
                    {advancedData && deployment.proofs.proof3DvP.submitBidTx?.txHash && (
                      <a
                        href={
                          (deployment.proofs.proof3DvP.submitBidTx.explorerUrl ??
                            getExplorerTxUrl(
                              chainId,
                              deployment.proofs.proof3DvP.submitBidTx.txHash,
                            )) ?? "#"
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-ink-secondary underline hover:text-ink"
                      >
                        submitBid ↗
                      </a>
                    )}
                  </div>
                </div>

                {deployment.proofs.proof4OpenDemo && (
                  <div className="rounded-xl border border-subtle bg-elevated-soft p-4.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-ink">
                        Prova 4 · Oferta &amp; Proposta Abertas (Oferta #
                        {deployment.proofs.proof4OpenDemo.offerId} / Bid #
                        {deployment.proofs.proof4OpenDemo.bidId})
                      </span>
                      <span className="rounded-full bg-gold-soft border border-gold-border px-3 py-0.5 text-xs font-bold text-gold">
                        {advancedData ? "OPEN ESCROW" : "EM CUSTÓDIA"}
                      </span>
                    </div>
                    <p className="text-ink-secondary leading-relaxed">
                      Oferta aberta de{" "}
                      <strong className="font-mono text-ink">
                        {formatTokenAmount(
                          BigInt(deployment.proofs.proof4OpenDemo.baseAmountEurt),
                        )}{" "}
                        EURt
                      </strong>{" "}
                      com proposta em escrow de{" "}
                      <strong className="font-mono text-ink">
                        {formatTokenAmount(
                          BigInt(deployment.proofs.proof4OpenDemo.grossPriceUsdt),
                        )}{" "}
                        USDt
                      </strong>{" "}
                      pronta para aceite ou cancelamento ao vivo.
                    </p>
                    <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
                      {deployment.proofs.proof4OpenDemo.txHash && (
                        <a
                          href={
                            (deployment.proofs.proof4OpenDemo.explorerUrl ??
                              getExplorerTxUrl(
                                chainId,
                                deployment.proofs.proof4OpenDemo.txHash,
                              )) ?? "#"
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="font-semibold text-gold underline hover:opacity-80"
                        >
                          {advancedData
                            ? `submitBid (${shortenHash(deployment.proofs.proof4OpenDemo.txHash)}) ↗`
                            : "Ver proposta no explorador ↗"}
                        </a>
                      )}
                      {advancedData &&
                        deployment.proofs.proof4OpenDemo.createOfferTx?.txHash && (
                          <a
                            href={
                              (deployment.proofs.proof4OpenDemo.createOfferTx.explorerUrl ??
                                getExplorerTxUrl(
                                  chainId,
                                  deployment.proofs.proof4OpenDemo.createOfferTx.txHash,
                                )) ?? "#"
                            }
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-ink-secondary underline hover:text-ink"
                          >
                            createOffer ↗
                          </a>
                        )}
                    </div>
                  </div>
                )}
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
                  title: "Prova B2 · Destinatário Sem KYC (W1 → W3)",
                  item: deployment.blockedProofs.proofB2UnregisteredRevert,
                },
              ].map(({ title, item }) => {
                const url =
                  item.explorerUrl ?? getExplorerTxUrl(chainId, item.txHash);
                const simpleReason =
                  BLOCKED_PROOF_REASON_SIMPLE[item.expectedError] ??
                  "Regra de compliance violada";

                return (
                  <div
                    key={title}
                    className="rounded-xl border border-danger-border bg-danger-soft p-4.5 space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-ink">{title}</span>
                      <span className="vault-btn-danger rounded-full px-3 py-0.5 text-xs font-bold font-mono">
                        {advancedData
                          ? `REVERTED (status = ${item.status})`
                          : "BLOQUEADA NA REDE"}
                      </span>
                    </div>

                    {advancedData ? (
                      <>
                        <p className="text-ink-secondary leading-relaxed">
                          Erro validado:{" "}
                          <code className="font-mono font-semibold text-danger-text">
                            {item.expectedError}
                          </code>{" "}
                          {item.errorSelector && (
                            <span className="font-mono text-xs text-ink-muted">
                              ({item.errorSelector})
                            </span>
                          )}{" "}
                          · Bloco{" "}
                          <span className="font-mono">
                            #{item.blockNumber.toLocaleString("pt-BR")}
                          </span>{" "}
                          · Gas{" "}
                          <span className="font-mono">
                            {item.gasUsed.toLocaleString("pt-BR")}
                          </span>
                        </p>
                        <div className="flex flex-wrap items-center gap-3 font-mono text-xs pt-1">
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
                      </>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-ink-secondary leading-relaxed">
                          Motivo confirmado:{" "}
                          <strong className="text-ink">{simpleReason}</strong>.
                          Nenhum ativo foi movimentado.
                        </p>
                        {url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-block text-xs font-semibold text-danger-text underline hover:opacity-80"
                          >
                            Ver comprovante público ↗
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
          </div>
        )}
      </section>

      {/* ===================================================================== */}
      {/* 3. FEED DE EVENTOS ON-CHAIN (paginado resiliente + Carregar mais)     */}
      {/* ===================================================================== */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
              Trilha Auditável de Eventos On-Chain
            </h2>
            <p className="text-sm text-ink-secondary mt-0.5">
              {advancedData ? (
                <>
                  Leitura paginada segura via{" "}
                  <code className="font-mono text-ink">eth_getLogs</code> com
                  fallback resiliente e adaptação automática de janela
                  {eventsQuery.data && (
                    <>
                      {" "}
                      (janela recente{" "}
                      <span className="font-mono text-ink">
                        #
                        {eventsQuery.data.scannedFromBlock.toLocaleString(
                          "pt-BR",
                        )}
                      </span>{" "}
                      →{" "}
                      <span className="font-mono text-ink">
                        #
                        {eventsQuery.data.scannedToBlock.toLocaleString(
                          "pt-BR",
                        )}
                      </span>
                      {eventsQuery.data.genesisIncluded && deployedBlock !== null
                        ? ` + deploy #${deployedBlock.toLocaleString("pt-BR")}`
                        : ""}
                      )
                    </>
                  )}
                  .
                </>
              ) : (
                "Histórico verificado de transferências, bloqueios, liquidações DvP e atualizações de lastro na rede."
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setExtraLogs([]);
              setLoadMoreCursor(null);
              setHasMoreOverride(null);
              setLoadMoreError(null);
              void eventsQuery.refetch();
            }}
            className="vault-btn-secondary min-h-[42px] rounded-xl px-4 py-2 text-sm font-semibold cursor-pointer shrink-0"
          >
            {eventsQuery.isFetching ? "Atualizando…" : "Atualizar Feed"}
          </button>
        </div>

        {eventsQuery.data?.warning && (
          <div className="rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-sm text-warning-text">
            {eventsQuery.data.warning}
          </div>
        )}

        {eventsQuery.isError ? (
          <div className="rounded-xl border border-danger-border bg-danger-soft p-5 text-sm text-danger-text flex flex-wrap items-center justify-between gap-3">
            <div>
              <strong className="block font-semibold text-ink">
                Não foi possível carregar a trilha de eventos agora.
              </strong>
              <span className="text-ink-secondary">
                O provedor RPC da testnet pode estar temporariamente
                congestionado. Clique ao lado para tentar novamente.
              </span>
            </div>
            <button
              type="button"
              onClick={() => eventsQuery.refetch()}
              className="vault-btn-danger min-h-[40px] rounded-xl px-4 py-2 text-sm font-semibold cursor-pointer shrink-0"
            >
              Tentar novamente
            </button>
          </div>
        ) : eventsQuery.isLoading ? (
          <div className="space-y-3" aria-busy="true" aria-label="Carregando eventos">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="vault-card-elevated rounded-xl p-4 space-y-2.5 animate-pulse"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="h-5 w-64 rounded-md bg-elevated" />
                  <div className="h-4 w-32 rounded-md bg-elevated" />
                </div>
                <div className="h-4 w-full max-w-xl rounded-md bg-elevated" />
              </div>
            ))}
          </div>
        ) : visibleTimelineItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-strong bg-elevated-soft p-6 text-center text-sm text-ink-secondary">
            Nenhum evento encontrado na janela consultada. Execute uma
            transferência, auditoria ou atestação de lastro para visualizar a
            trilha em tempo real.
          </div>
        ) : (
          <div className="space-y-4">
            <ol className="space-y-3">
              {visibleTimelineItems.map((ev) => {
                const url = getExplorerTxUrl(chainId, ev.txHash);
                return (
                  <li
                    key={ev.id}
                    className="vault-card-elevated rounded-xl p-4 sm:p-4.5 text-sm space-y-2 hover:border-strong transition-colors"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <span
                          className={`rounded-full px-3 py-0.5 text-xs font-bold ${ev.badgeCls}`}
                        >
                          {advancedData ? ev.badgeTechnical : ev.badgeSimple}
                        </span>
                        <strong className="text-ink">
                          {advancedData ? ev.titleTechnical : ev.titleSimple}
                        </strong>
                      </div>
                      <div className="flex items-center gap-2 font-mono text-xs text-ink-muted">
                        {advancedData && (
                          <>
                            <span>
                              Bloco #{ev.blockNumber.toLocaleString("pt-BR")}
                            </span>
                            {ev.timestamp > 0n && <span>·</span>}
                          </>
                        )}
                        {ev.timestamp > 0n && (
                          <span>{formatTimestampPtBr(ev.timestamp)}</span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-ink-secondary">
                      <span>
                        {advancedData ? ev.detailTechnical : ev.detailSimple}
                      </span>
                      {advancedData ? (
                        url ? (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-xs font-semibold text-gold hover:text-gold-hover hover:underline shrink-0"
                          >
                            {shortenHash(ev.txHash)} ↗
                          </a>
                        ) : (
                          <span className="font-mono text-xs text-ink-muted shrink-0">
                            {shortenHash(ev.txHash)}
                          </span>
                        )
                      ) : (
                        url && (
                          <a
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs font-semibold text-gold hover:text-gold-hover hover:underline shrink-0"
                          >
                            Comprovante ↗
                          </a>
                        )
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>

            {loadMoreError && (
              <p className="text-xs sm:text-sm text-danger-text">
                {loadMoreError}
              </p>
            )}

            {(hasMoreToShowLocally || canLoadOlderBlocks) && (
              <div className="flex items-center justify-between flex-wrap gap-3 pt-1">
                <span className="text-xs sm:text-sm text-ink-muted">
                  Exibindo {visibleTimelineItems.length} de{" "}
                  {timelineItems.length} eventos recuperados
                </span>
                <button
                  type="button"
                  disabled={isLoadingMore}
                  onClick={handleLoadMoreEvents}
                  className="vault-btn-secondary min-h-[42px] rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {isLoadingMore
                    ? "Carregando histórico…"
                    : hasMoreToShowLocally
                      ? "Mostrar mais eventos"
                      : "Carregar blocos mais antigos"}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
