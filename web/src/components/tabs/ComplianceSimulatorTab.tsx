"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  encodeFunctionData,
  keccak256,
  stringToHex,
  zeroHash,
  type Address,
} from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import {
  formatDurationPtBr,
  formatJurisdictionLabel,
} from "@rwa/shared";
import {
  IdentityRegistryAbi,
  ProtocolTimelockAbi,
  RegulatedTokenAbi,
  SecondaryMarketAbi,
} from "@/abi";
import {
  getContractsForChain,
  getDemoWalletsForChain,
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import {
  formatTimestampPtBr,
  formatTokenAmount,
  shortenAddress,
} from "@/lib/format";
import {
  DEMO_PERSONA_CATALOG,
  DEMO_WALLET_IDS,
  callSandboxExecute,
  formatPersonaRole,
  type ScheduledGovernanceOpPayload,
} from "@/lib/protocol";
import { useAdvancedData } from "../PreferencesProvider";
import { GovernanceConfigPanel } from "./GovernanceConfigPanel";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

const IDENTITY_STATUS_META: Record<
  number,
  { simple: string; technical: string; cls: string }
> = {
  0: {
    simple: "Carteira sem KYC",
    technical: "NONE (Não cadastrada)",
    cls: "bg-elevated text-ink-secondary border border-subtle",
  },
  1: {
    simple: "Aprovada",
    technical: "APPROVED",
    cls: "bg-success-soft text-success-text border border-success-border",
  },
  2: {
    simple: "Revogada",
    technical: "REVOKED",
    cls: "bg-danger-soft text-danger-text border border-danger-border",
  },
};

export function ComplianceSimulatorTab({
  chainId,
  executionMode,
  sandboxEnabledForChain,
  connectedAddress,
  walletChainId,
  refreshNonce,
  onRefreshGlobal,
}: TabCommonProps) {
  const { advancedData } = useAdvancedData();
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);
  const [pendingUnpauseOp, setPendingUnpauseOp] =
    useState<ScheduledGovernanceOpPayload | null>(null);
  const [unpauseNowSec, setUnpauseNowSec] = useState<number>(() =>
    Math.floor(Date.now() / 1000),
  );

  // Limpa feedback obsoleto ao trocar de rede ou modo de execução (AUD7-04)
  useEffect(() => {
    setFeedback(null);
    setPendingUnpauseOp(null);
  }, [chainId, executionMode]);

  useEffect(() => {
    if (!pendingUnpauseOp) return;
    const t = setInterval(() => setUnpauseNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(t);
  }, [pendingUnpauseOp]);

  const simQuery = useQuery({
    queryKey: [
      "compliance-simulator-wallets",
      chainId,
      connectedAddress ?? "none",
      refreshNonce,
    ],
    enabled: Boolean(
      isDeployed &&
        publicClient &&
        contracts.identityRegistry &&
        contracts.eurt &&
        contracts.usdt &&
        contracts.gbpt &&
        contracts.secondaryMarket &&
        demoWallets,
    ),
    refetchInterval: 15_000,
    queryFn: async () => {
      if (
        !publicClient ||
        !contracts.identityRegistry ||
        !contracts.eurt ||
        !contracts.usdt ||
        !contracts.gbpt ||
        !contracts.secondaryMarket ||
        !demoWallets
      ) {
        return null;
      }

      const registryAddr = contracts.identityRegistry;
      const eurtAddr = contracts.eurt;
      const usdtAddr = contracts.usdt;
      const gbptAddr = contracts.gbpt;
      const marketAddr = contracts.secondaryMarket;

      const [block, eurtPaused, jur999Allowed] = await Promise.all([
        publicClient.getBlock({ blockTag: "latest" }),
        publicClient.readContract({
          address: eurtAddr,
          abi: RegulatedTokenAbi,
          functionName: "paused",
        }),
        publicClient.readContract({
          address: registryAddr,
          abi: IdentityRegistryAbi,
          functionName: "isJurisdictionAllowed",
          args: [999],
        }),
      ]);

      // Lê identidade, elegibilidade, saldos e escrow das 9 carteiras sintéticas via multicall
      const calls = DEMO_WALLET_IDS.flatMap((id) => {
        const wallet = demoWallets[id];
        return [
          {
            address: registryAddr,
            abi: IdentityRegistryAbi,
            functionName: "getIdentity" as const,
            args: [wallet] as const,
          },
          {
            address: registryAddr,
            abi: IdentityRegistryAbi,
            functionName: "isEffectiveApproved" as const,
            args: [wallet] as const,
          },
          {
            address: registryAddr,
            abi: IdentityRegistryAbi,
            functionName: "isKycExpired" as const,
            args: [wallet] as const,
          },
          {
            address: eurtAddr,
            abi: RegulatedTokenAbi,
            functionName: "balanceOf" as const,
            args: [wallet] as const,
          },
          {
            address: usdtAddr,
            abi: RegulatedTokenAbi,
            functionName: "balanceOf" as const,
            args: [wallet] as const,
          },
          {
            address: gbptAddr,
            abi: RegulatedTokenAbi,
            functionName: "balanceOf" as const,
            args: [wallet] as const,
          },
          {
            address: marketAddr,
            abi: SecondaryMarketAbi,
            functionName: "escrowedBalanceOf" as const,
            args: [eurtAddr, wallet] as const,
          },
          {
            address: marketAddr,
            abi: SecondaryMarketAbi,
            functionName: "escrowedBalanceOf" as const,
            args: [usdtAddr, wallet] as const,
          },
        ];
      });

      const results = await publicClient.multicall({
        contracts: calls,
        allowFailure: true,
      });

      const rows = DEMO_WALLET_IDS.map((id, idx) => {
        const base = idx * 8;
        const meta = DEMO_PERSONA_CATALOG.find((p) => p.id === id);
        const identityRes = results[base];
        const effRes = results[base + 1];
        const expRes = results[base + 2];
        const eurtRes = results[base + 3];
        const usdtRes = results[base + 4];
        const gbptRes = results[base + 5];
        const escrowEurtRes = results[base + 6];
        const escrowUsdtRes = results[base + 7];

        const record =
          identityRes?.status === "success"
            ? (identityRes.result as {
                status: number;
                jurisdiction: number;
                lockupUntil: bigint;
                kycExpiresAt: bigint;
                updatedAt: bigint;
              })
            : {
                status: 0,
                jurisdiction: 0,
                lockupUntil: 0n,
                kycExpiresAt: 0n,
                updatedAt: 0n,
              };

        return {
          id,
          address: demoWallets[id],
          meta,
          status: Number(record.status),
          jurisdiction: Number(record.jurisdiction),
          lockupUntil: record.lockupUntil,
          kycExpiresAt: record.kycExpiresAt,
          isEffectiveApproved:
            effRes?.status === "success" ? Boolean(effRes.result) : false,
          isKycExpired:
            expRes?.status === "success" ? Boolean(expRes.result) : false,
          eurtBalance:
            eurtRes?.status === "success" ? (eurtRes.result as bigint) : 0n,
          usdtBalance:
            usdtRes?.status === "success" ? (usdtRes.result as bigint) : 0n,
          gbptBalance:
            gbptRes?.status === "success" ? (gbptRes.result as bigint) : 0n,
          escrowedEurt:
            escrowEurtRes?.status === "success"
              ? (escrowEurtRes.result as bigint)
              : 0n,
          escrowedUsdt:
            escrowUsdtRes?.status === "success"
              ? (escrowUsdtRes.result as bigint)
              : 0n,
        };
      });

      return {
        blockTimestamp: block.timestamp,
        eurtPaused,
        jur999Allowed,
        rows,
      };
    },
  });

  const canWriteAdmin =
    (executionMode === "sandbox" && sandboxEnabledForChain) ||
    (executionMode === "wallet" &&
      Boolean(connectedAddress) &&
      walletChainId === chainId);

  const runAdminAction = async (
    key: string,
    sandboxPayload: Record<string, unknown>,
    walletExecutor: () => Promise<`0x${string}`>,
    successTitle: string,
  ) => {
    setBusyKey(key);
    setFeedback(null);
    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          chainId,
          ...sandboxPayload,
        });
        if (res.ok && res.governanceOp) {
          setPendingUnpauseOp(res.governanceOp);
          setUnpauseNowSec(Math.floor(Date.now() / 1000));
        }
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok ? successTitle : "Ação administrativa recusada",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (executionMode === "wallet" && publicClient) {
        const txHash = await walletExecutor();
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: successTitle,
          message:
            "Alteração administrativa confirmada na rede pela carteira conectada.",
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      onRefreshGlobal();
      await simQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err);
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

  if (!isDeployed || !demoWallets) {
    return (
      <EmptyDeploymentNotice
        chainId={chainId}
        moduleName="Simulador de Compliance"
      />
    );
  }

  // Evita Date.now() durante o render inicial (AUD7-08)
  const nowTs = simQuery.data?.blockTimestamp ?? 0n;
  const getSafeActionNowTs = () =>
    simQuery.data?.blockTimestamp ?? BigInt(Math.floor(Date.now() / 1000));
  const eurtPaused = simQuery.data?.eurtPaused ?? false;
  const jur999Allowed = simQuery.data?.jur999Allowed ?? false;

  return (
    <div className="space-y-6">
      {feedback && (
        <ActionFeedbackCard
          feedback={feedback}
          chainId={chainId}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {/* Cabeçalho Zero PII + Controles Globais */}
      <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
                Painel de Compliance &amp; Carteiras Sintéticas (W1..W9)
              </h2>
              <span className="inline-flex items-center rounded-full bg-success-soft px-3 py-0.5 text-xs font-semibold text-success-text border border-success-border">
                Zero PII · LGPD
              </span>
            </div>
            <p className="text-sm text-ink-secondary mt-1.5 leading-relaxed">
              {advancedData ? (
                <>
                  Os apelidos <code className="font-mono text-ink">W1..W9</code>{" "}
                  existem apenas na interface off-chain. Na blockchain, o{" "}
                  <code className="font-mono text-ink">IdentityRegistry</code>{" "}
                  armazena somente endereço EVM, status técnico, código ISO
                  numérico, carência e validade KYC.
                </>
              ) : (
                "Gerencie aprovação KYC, renovação de validade, períodos de carência e políticas globais das carteiras de demonstração sem expor dados pessoais."
              )}
            </p>
          </div>

          <button
            type="button"
            onClick={() => simQuery.refetch()}
            className="vault-btn-secondary min-h-[42px] rounded-xl px-4 py-2 text-sm font-semibold cursor-pointer shrink-0"
          >
            {simQuery.isFetching ? "Sincronizando…" : "Atualizar Estados"}
          </button>
        </div>

        {/* Controles Globais: Pausa EURt e Jurisdição 999 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-subtle">
          <div className="vault-card-elevated rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <div className="font-semibold text-ink">
                Pausa Emergencial do Ativo EURt
              </div>
              <div className="text-ink-secondary mt-1">
                Estado atual:{" "}
                <strong
                  className={
                    eurtPaused ? "text-danger-text" : "text-success-text"
                  }
                >
                  {eurtPaused
                    ? advancedData
                      ? "PAUSADO (TOKEN_PAUSED)"
                      : "PAUSADO"
                    : "ATIVO"}
                </strong>
              </div>
            </div>
            {eurtPaused && pendingUnpauseOp ? (
              <button
                type="button"
                disabled={
                  !canWriteAdmin ||
                  busyKey !== null ||
                  pendingUnpauseOp.readyAt > unpauseNowSec
                }
                onClick={async () => {
                  const op = pendingUnpauseOp;
                  await runAdminAction(
                    "execUnpauseEurt",
                    {
                      action: "executeGovernanceOp",
                      target: op.target,
                      data: op.data,
                      salt: op.salt,
                      summary: op.summary,
                    },
                    () =>
                      writeContractAsync({
                        chainId,
                        address: contracts.protocolTimelock!,
                        abi: ProtocolTimelockAbi,
                        functionName: "execute",
                        args: [op.target, 0n, op.data, zeroHash, op.salt],
                      }),
                    "EURt despausado via ProtocolTimelock!",
                  );
                  setPendingUnpauseOp(null);
                }}
                className="vault-btn-success min-h-[42px] rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-45 cursor-pointer shrink-0"
              >
                {busyKey === "execUnpauseEurt"
                  ? "Executando…"
                  : pendingUnpauseOp.readyAt > unpauseNowSec
                    ? `Aguardando Timelock (${Math.max(0, pendingUnpauseOp.readyAt - unpauseNowSec)}s)`
                    : "Executar Despausa (Timelock)"}
              </button>
            ) : (
              <button
                type="button"
                disabled={!canWriteAdmin || busyKey !== null}
                onClick={() =>
                  runAdminAction(
                    "togglePause",
                    { action: "togglePause", token: "EURt", paused: !eurtPaused },
                    async () => {
                      if (!eurtPaused) {
                        return writeContractAsync({
                          chainId,
                          address: contracts.eurt!,
                          abi: RegulatedTokenAbi,
                          functionName: "pause",
                        });
                      }
                      const data = encodeFunctionData({
                        abi: RegulatedTokenAbi,
                        functionName: "unpause",
                      });
                      const minDelay = await publicClient!.readContract({
                        address: contracts.protocolTimelock!,
                        abi: ProtocolTimelockAbi,
                        functionName: "getMinDelay",
                      });
                      const salt = keccak256(
                        stringToHex(`VAULT_UNPAUSE_EURT_${Date.now()}`),
                      );
                      const operationId = await publicClient!.readContract({
                        address: contracts.protocolTimelock!,
                        abi: ProtocolTimelockAbi,
                        functionName: "hashOperation",
                        args: [contracts.eurt!, 0n, data, zeroHash, salt],
                      });
                      const hash = await writeContractAsync({
                        chainId,
                        address: contracts.protocolTimelock!,
                        abi: ProtocolTimelockAbi,
                        functionName: "schedule",
                        args: [contracts.eurt!, 0n, data, zeroHash, salt, minDelay],
                      });
                      const readyAt =
                        Math.floor(Date.now() / 1000) + Number(minDelay);
                      setPendingUnpauseOp({
                        operationId,
                        target: contracts.eurt!,
                        data,
                        salt,
                        minDelay: Number(minDelay),
                        readyAt,
                        summary: "Despausar EURt (unpause via Timelock)",
                        token: "EURt",
                        scheduleTxHash: hash,
                      });
                      setUnpauseNowSec(Math.floor(Date.now() / 1000));
                      return hash;
                    },
                    eurtPaused
                      ? "Despausa de EURt agendada no Timelock!"
                      : "EURt pausado imediatamente!",
                  )
                }
                className={`min-h-[42px] rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-45 cursor-pointer shrink-0 ${
                  eurtPaused ? "vault-btn-success" : "vault-btn-danger"
                }`}
              >
                {busyKey === "togglePause"
                  ? "Executando…"
                  : eurtPaused
                    ? "Agendar Despausa EURt"
                    : "Pausar EURt"}
              </button>
            )}
          </div>

          <div className="vault-card-elevated rounded-xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              <div className="font-semibold text-ink">
                {advancedData
                  ? "Política de Jurisdição Restrita (ISO 999)"
                  : "Política de Jurisdição Restrita (999)"}
              </div>
              <div className="text-ink-secondary mt-1">
                Estado atual:{" "}
                <strong
                  className={
                    jur999Allowed ? "text-success-text" : "text-danger-text"
                  }
                >
                  {jur999Allowed ? "PERMITIDA" : "BLOQUEADA"}
                </strong>
              </div>
            </div>
            <button
              type="button"
              disabled={!canWriteAdmin || busyKey !== null}
              onClick={() =>
                runAdminAction(
                  "toggleJur999",
                  {
                    action: "setJurisdictionAllowed",
                    jurisdiction: 999,
                    allowed: !jur999Allowed,
                  },
                  () =>
                    writeContractAsync({
                      chainId,
                      address: contracts.identityRegistry!,
                      abi: IdentityRegistryAbi,
                      functionName: "setJurisdictionAllowed",
                      args: [999, !jur999Allowed],
                    }),
                  !jur999Allowed
                    ? "Jurisdição 999 habilitada!"
                    : "Jurisdição 999 bloqueada!",
                )
              }
              className={`min-h-[42px] rounded-xl px-5 py-2.5 text-sm font-semibold disabled:opacity-45 cursor-pointer shrink-0 ${
                jur999Allowed ? "vault-btn-danger" : "vault-btn-gold"
              }`}
            >
              {busyKey === "toggleJur999"
                ? "Executando…"
                : jur999Allowed
                  ? advancedData
                    ? "Bloquear ISO 999"
                    : "Bloquear Jurisdição 999"
                  : advancedData
                    ? "Permitir ISO 999"
                    : "Permitir Jurisdição 999"}
            </button>
          </div>
        </div>
      </section>

      {/* Painel No-Code de Governança e Regras (Timelock + Compliance) */}
      <GovernanceConfigPanel
        chainId={chainId}
        executionMode={executionMode}
        sandboxEnabledForChain={sandboxEnabledForChain}
        connectedAddress={connectedAddress}
        walletChainId={walletChainId}
        refreshNonce={refreshNonce}
        onRefreshGlobal={onRefreshGlobal}
      />

      {/* Tabela Ao Vivo das 9 Carteiras Sintéticas */}
      <section className="vault-card rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-elevated-soft border-b border-subtle text-xs font-semibold uppercase tracking-[0.08em] text-ink-muted">
              <tr>
                <th className="px-4 py-4">Carteira</th>
                <th className="px-3.5 py-4">Status &amp; Elegibilidade</th>
                <th className="px-3.5 py-4">Jurisdição / Carência</th>
                <th className="px-3.5 py-4">Saldos (EURt · USDt · GBPt)</th>
                <th className="px-3.5 py-4">Custódia</th>
                <th className="px-4 py-4 text-right">Ações de Compliance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-subtle">
              {(simQuery.data?.rows ?? []).map((row) => {
                const statusMeta =
                  IDENTITY_STATUS_META[row.status] ?? IDENTITY_STATUS_META[0];
                const lockupRemaining =
                  nowTs > 0n && row.lockupUntil > nowTs
                    ? row.lockupUntil - nowTs
                    : 0n;
                const defaultJur =
                  row.jurisdiction > 0
                    ? row.jurisdiction
                    : (row.meta?.defaultJurisdiction ?? 76);

                const rawJurLabel = formatJurisdictionLabel(row.jurisdiction);
                const cleanJurLabel = advancedData
                  ? rawJurLabel
                  : rawJurLabel.replace(/\s*\(ISO\s*\d+\)/gi, "");

                return (
                  <tr
                    key={row.id}
                    className="hover:bg-elevated-soft/55 transition-colors align-top"
                  >
                    <td className="px-4 py-4">
                      <div className="font-mono text-base font-bold text-ink">
                        {row.id}
                      </div>
                      {advancedData && (
                        <div className="font-mono text-xs text-ink-muted mt-0.5">
                          {shortenAddress(row.address)}
                        </div>
                      )}
                      {row.meta?.role && (
                        <div className="text-xs text-ink-secondary mt-1 max-w-[210px] leading-snug">
                          {formatPersonaRole(row.meta.role, advancedData)}
                        </div>
                      )}
                    </td>

                    <td className="px-3.5 py-4 space-y-2">
                      <span
                        className={`inline-block rounded-full px-3 py-0.5 text-xs font-bold ${statusMeta.cls}`}
                      >
                        {advancedData
                          ? statusMeta.technical
                          : statusMeta.simple}
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        <span
                          className={`rounded-md px-2 py-0.5 text-xs font-semibold border ${
                            row.isEffectiveApproved
                              ? "bg-success-soft text-success-text border-success-border"
                              : "bg-elevated text-ink-secondary border-subtle"
                          }`}
                        >
                          {advancedData
                            ? `Efetiva: ${row.isEffectiveApproved ? "Sim" : "Não"}`
                            : row.isEffectiveApproved
                              ? "Elegível"
                              : "Bloqueada"}
                        </span>
                        {row.isKycExpired && (
                          <span className="rounded-md bg-warning-soft border border-warning-border px-2 py-0.5 text-xs font-semibold text-warning-text">
                            KYC Expirado
                          </span>
                        )}
                      </div>
                      {row.kycExpiresAt > 0n && (
                        <div className="text-xs text-ink-muted">
                          Validade: {formatTimestampPtBr(row.kycExpiresAt)}
                        </div>
                      )}
                    </td>

                    <td className="px-3.5 py-4 space-y-1.5">
                      <div className="font-medium text-ink">
                        {cleanJurLabel}
                      </div>
                      <div className="text-xs text-ink-secondary">
                        Carência:{" "}
                        {lockupRemaining > 0n ? (
                          <span className="font-mono font-semibold text-warning-text">
                            {formatDurationPtBr(lockupRemaining)}
                          </span>
                        ) : (
                          <span className="text-ink-muted">Liberada</span>
                        )}
                      </div>
                    </td>

                    <td className="px-3.5 py-4 font-mono text-xs sm:text-sm space-y-1">
                      <div>
                        <span className="text-ink-muted">EURt:</span>{" "}
                        <strong className="text-ink">
                          {formatTokenAmount(row.eurtBalance)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-ink-muted">USDt:</span>{" "}
                        <strong className="text-ink">
                          {formatTokenAmount(row.usdtBalance)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-ink-muted">GBPt:</span>{" "}
                        <strong className="text-ink">
                          {formatTokenAmount(row.gbptBalance)}
                        </strong>
                      </div>
                    </td>

                    <td className="px-3.5 py-4 font-mono text-xs sm:text-sm space-y-1">
                      <div>
                        <span className="text-ink-muted">EURt:</span>{" "}
                        <span className="text-gold font-semibold">
                          {formatTokenAmount(row.escrowedEurt)}
                        </span>
                      </div>
                      <div>
                        <span className="text-ink-muted">USDt:</span>{" "}
                        <span className="text-gold font-semibold">
                          {formatTokenAmount(row.escrowedUsdt)}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-4 text-right">
                      <div className="flex flex-wrap justify-end gap-2">
                        {row.status !== 2 && row.status !== 0 && (
                          <button
                            type="button"
                            disabled={!canWriteAdmin || busyKey !== null}
                            onClick={() =>
                              runAdminAction(
                                `revoke-${row.id}`,
                                {
                                  action: "revokeIdentity",
                                  wallet: row.address,
                                  reason: `DEMO_REVOKE_${row.id}`,
                                },
                                () =>
                                  writeContractAsync({
                                    chainId,
                                    address: contracts.identityRegistry!,
                                    abi: IdentityRegistryAbi,
                                    functionName: "revokeIdentity",
                                    args: [
                                      row.address as Address,
                                      `DEMO_REVOKE_${row.id}`,
                                    ],
                                  }),
                                `${row.id} revogada com sucesso!`,
                              )
                            }
                            className="vault-btn-danger min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
                          >
                            {busyKey === `revoke-${row.id}`
                              ? "Revogando…"
                              : "Revogar"}
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={!canWriteAdmin || busyKey !== null}
                          onClick={() =>
                            runAdminAction(
                              `approve-${row.id}`,
                              {
                                action: "approveIdentity",
                                wallet: row.address,
                                jurisdiction:
                                  defaultJur === 999 ? 76 : defaultJur,
                                lockupSeconds: 0,
                                kycDays: 365,
                              },
                              () => {
                                const expiry =
                                  getSafeActionNowTs() + 365n * 86_400n;
                                return writeContractAsync({
                                  chainId,
                                  address: contracts.identityRegistry!,
                                  abi: IdentityRegistryAbi,
                                  functionName: "setIdentity",
                                  args: [
                                    row.address as Address,
                                    defaultJur === 999 ? 76 : defaultJur,
                                    0n,
                                    expiry,
                                  ],
                                });
                              },
                              `${row.id} aprovada/reabilitada (+365d KYC)!`,
                            )
                          }
                          className="vault-btn-success min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
                        >
                          {busyKey === `approve-${row.id}`
                            ? "Aprovando…"
                            : "Aprovar"}
                        </button>

                        {row.status !== 0 && (
                          <>
                            <button
                              type="button"
                              disabled={!canWriteAdmin || busyKey !== null}
                              onClick={() =>
                                runAdminAction(
                                  `renew-${row.id}`,
                                  {
                                    action: "renewKyc",
                                    wallet: row.address,
                                    kycDays: 365,
                                  },
                                  () =>
                                    writeContractAsync({
                                      chainId,
                                      address: contracts.identityRegistry!,
                                      abi: IdentityRegistryAbi,
                                      functionName: "renewKyc",
                                      args: [
                                        row.address as Address,
                                        getSafeActionNowTs() + 365n * 86_400n,
                                      ],
                                    }),
                                  `KYC de ${row.id} renovado (+365d)!`,
                                )
                              }
                              className="min-h-[36px] rounded-lg border border-gold-border bg-gold-soft px-3.5 py-1.5 text-xs sm:text-sm font-semibold text-gold hover:border-active disabled:opacity-45 cursor-pointer"
                            >
                              {busyKey === `renew-${row.id}`
                                ? "Renovando…"
                                : "+365d KYC"}
                            </button>

                            <button
                              type="button"
                              disabled={!canWriteAdmin || busyKey !== null}
                              onClick={() => {
                                const apply = lockupRemaining === 0n;
                                const seconds = apply
                                  ? 12 * 86400 + 4 * 3600
                                  : 0;
                                return runAdminAction(
                                  `lockup-${row.id}`,
                                  {
                                    action: "setLockup",
                                    wallet: row.address,
                                    lockupSeconds: seconds,
                                  },
                                  () =>
                                    writeContractAsync({
                                      chainId,
                                      address: contracts.identityRegistry!,
                                      abi: IdentityRegistryAbi,
                                      functionName: "setLockup",
                                      args: [
                                        row.address as Address,
                                        apply
                                          ? getSafeActionNowTs() +
                                            BigInt(seconds)
                                          : 0n,
                                      ],
                                    }),
                                  apply
                                    ? `Carência de 12d 4h aplicada em ${row.id}!`
                                    : `Carência zerada em ${row.id}!`,
                                );
                              }}
                              className="vault-btn-secondary min-h-[36px] rounded-lg px-3.5 py-1.5 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
                            >
                              {busyKey === `lockup-${row.id}`
                                ? "Atualizando…"
                                : lockupRemaining > 0n
                                  ? "Zerar Carência"
                                  : "Aplicar Carência"}
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
