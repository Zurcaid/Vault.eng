"use client";

import { useQuery } from "@tanstack/react-query";
import { parseAbiItem, zeroAddress, type Address, type Hash } from "viem";
import { usePublicClient } from "wagmi";
import {
  COMPLIANCE_ERROR_CATALOG,
  decodeFailureMask,
  formatBpsPercentPtBr,
  formatJurisdictionLabel,
  toHexMask,
} from "@rwa/shared";
import {
  ComplianceEngineAbi,
  IReserveAttestationAbi,
  RegulatedTokenAbi,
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
import { fetchLogsPaginated } from "@/lib/eventLogs";
import {
  formatTimestampPtBr,
  formatTokenAmount,
  shortenAddress,
  shortenHash,
} from "@/lib/format";
import { resolveWalletDisplay } from "@/lib/protocol";
import { EmptyDeploymentNotice, type TabCommonProps } from "./types";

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

interface TimelineEventItem {
  id: string;
  blockNumber: bigint;
  logIndex: number;
  txHash: Hash;
  timestamp: bigint;
  category: "BLOCK" | "SETTLEMENT" | "REVOCATION" | "IDENTITY" | "UPGRADE";
  badge: string;
  badgeCls: string;
  title: string;
  detail: string;
}

export function AuditAndProofsTab({
  chainId,
  refreshNonce,
}: TabCommonProps) {
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const deployment = getDeploymentForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const deployedBlock = getDeployedBlockForChain(chainId);
  const publicClient = usePublicClient({ chainId });

  // 1. Leitura de Governança e Gancho IReserveAttestation
  const governanceQuery = useQuery({
    queryKey: ["audit-governance-reserve", chainId, refreshNonce],
    enabled: Boolean(
      isDeployed &&
        publicClient &&
        contracts.eurt &&
        contracts.complianceEngine &&
        contracts.secondaryMarket,
    ),
    refetchInterval: 20_000,
    queryFn: async () => {
      if (
        !publicClient ||
        !contracts.eurt ||
        !contracts.complianceEngine ||
        !contracts.secondaryMarket
      ) {
        return null;
      }

      const [
        engineVersion,
        reserveAttestationAddr,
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
          address: contracts.eurt,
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

      let reserveDetails: {
        attestedReserve: bigint;
        attestedAt: bigint;
        validUntil: bigint;
        auditor: Address;
        reportHash: Hash;
        isValid: boolean;
      } | null = null;

      if (
        reserveAttestationAddr &&
        reserveAttestationAddr.toLowerCase() !== zeroAddress
      ) {
        try {
          const [report, isValid] = await Promise.all([
            publicClient.readContract({
              address: reserveAttestationAddr,
              abi: IReserveAttestationAbi,
              functionName: "getLatestAttestation",
              args: [contracts.eurt],
            }),
            publicClient.readContract({
              address: reserveAttestationAddr,
              abi: IReserveAttestationAbi,
              functionName: "isReserveValid",
              args: [contracts.eurt, eurtTotalSupply],
            }),
          ]);
          reserveDetails = {
            attestedReserve: report.attestedReserve,
            attestedAt: report.attestedAt,
            validUntil: report.validUntil,
            auditor: report.auditor,
            reportHash: report.reportHash,
            isValid,
          };
        } catch {
          reserveDetails = null;
        }
      }

      return {
        engineVersion,
        reserveAttestationAddr,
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

  // 2. Feed de Eventos On-Chain via fetchLogsPaginated (janelas fixas de 5.000 blocos)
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
      // Executa em 2 lotes sequenciais com maxChunks=6 para suavizar rajadas de eth_getLogs em RPC público (AUD7-05)
      const [blockedRes, settledRes, upgradedRes] = await Promise.all([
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
      ]);

      const [revokedRes, updatedRes] = await Promise.all([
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
      ].filter((w): w is string => Boolean(w));

      const effectiveFromBlocks = [
        blockedRes.scannedFromBlock,
        settledRes.scannedFromBlock,
        revokedRes.scannedFromBlock,
        updatedRes.scannedFromBlock,
        upgradedRes.scannedFromBlock,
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

  const contractEntries: { label: string; address: Address | null }[] = [
    { label: "IdentityRegistry", address: contracts.identityRegistry },
    { label: "ComplianceEngine", address: contracts.complianceEngine },
    { label: "EURt (RegulatedToken)", address: contracts.eurt },
    { label: "USDt (RegulatedToken)", address: contracts.usdt },
    { label: "GBPt (RegulatedToken)", address: contracts.gbpt },
    { label: "SecondaryMarket", address: contracts.secondaryMarket },
    { label: "ReserveAttestation", address: contracts.reserveAttestation },
  ];

  const gov = governanceQuery.data;
  const reserveConnected = Boolean(
    gov?.reserveAttestationAddr &&
      gov.reserveAttestationAddr.toLowerCase() !== zeroAddress,
  );

  return (
    <div className="space-y-6">
      {/* ===================================================================== */}
      {/* 1. GOVERNANÇA & CONTRATOS VERIFICADOS + GANCHO DE LASTRO              */}
      {/* ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Card de Governança e Contratos */}
        <section className="lg:col-span-7 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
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

        {/* Card do Gancho de Prova de Lastro (IReserveAttestation) */}
        <section className="lg:col-span-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Gancho de Prova de Lastro
              </h3>
              <p className="text-xs text-slate-500">
                Leitura ao vivo de <code className="font-mono">EURt.reserveAttestation()</code>
              </p>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                reserveConnected
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-indigo-50 text-indigo-800"
              }`}
            >
              {reserveConnected ? "Acoplado" : "Pronto (Fase 8)"}
            </span>
          </div>

          {!reserveConnected ? (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-xs text-indigo-950 space-y-2">
              <p className="font-semibold">
                Pronto para acoplamento sem redeployment do núcleo (address(0))
              </p>
              <p className="leading-relaxed text-indigo-900">
                O contrato <code className="font-mono">RegulatedToken</code> já expõe o gancho{" "}
                <code className="font-mono">setReserveAttestation(address, reason)</code> validado via ERC-165.
                Quando conectado a um módulo <code className="font-mono">IReserveAttestation</code> na Fase 8, toda nova emissão (<code className="font-mono">mint</code>) exigirá atestação de lastro vigente e suficiente — bloqueando com <code className="font-mono">ReserveAttestationInvalid</code> caso expirada.
              </p>
            </div>
          ) : gov?.reserveDetails ? (
            <div className="space-y-2.5 text-xs">
              <div
                className={`rounded-xl border p-3 font-semibold ${
                  gov.reserveDetails.isValid
                    ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                    : "border-rose-200 bg-rose-50 text-rose-900"
                }`}
              >
                isReserveValid(EURt):{" "}
                {gov.reserveDetails.isValid ? "VÁLIDA ✓" : "EXPIRADA / INSUFICIENTE ✗"}
              </div>
              <dl className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200">
                  <dt className="text-slate-500">Lastro Atestado</dt>
                  <dd className="font-mono font-semibold text-slate-900">
                    {formatTokenAmount(gov.reserveDetails.attestedReserve)} EURt
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200">
                  <dt className="text-slate-500">Validade</dt>
                  <dd className="font-mono font-semibold text-slate-900">
                    {formatTimestampPtBr(gov.reserveDetails.validUntil)}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200 col-span-2">
                  <dt className="text-slate-500">Auditor / Hash do Relatório</dt>
                  <dd className="font-mono text-[11px] text-slate-800 break-all mt-0.5">
                    {shortenAddress(gov.reserveDetails.auditor)} ·{" "}
                    {shortenHash(gov.reserveDetails.reportHash)}
                  </dd>
                </div>
              </dl>
            </div>
          ) : (
            <p className="text-xs text-slate-500">
              Módulo acoplado em{" "}
              <code className="font-mono">{gov?.reserveAttestationAddr}</code>.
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
      {/* 3. FEED DE EVENTOS ON-CHAIN (fetchLogsPaginated)                      */}
      {/* ===================================================================== */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Trilha Auditável de Eventos On-Chain
            </h3>
            <p className="text-xs text-slate-500">
              Leitura paginada segura via <code className="font-mono">eth_getLogs</code> em janelas de 5.000 blocos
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
            Nenhum evento encontrado na janela consultada. Execute uma transferência, auditoria ou alteração de compliance para visualizar a trilha em tempo real.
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
