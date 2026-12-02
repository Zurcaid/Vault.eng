"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import {
  formatDurationPtBr,
  formatJurisdictionLabel,
} from "@rwa/shared";
import {
  IdentityRegistryAbi,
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
import { formatTimestampPtBr, formatTokenAmount, shortenAddress } from "@/lib/format";
import {
  DEMO_PERSONA_CATALOG,
  DEMO_WALLET_IDS,
  callSandboxExecute,
} from "@/lib/protocol";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

const IDENTITY_STATUS_META: Record<number, { label: string; cls: string }> = {
  0: { label: "NONE (Não cadastrada)", cls: "bg-slate-200 text-slate-700" },
  1: { label: "APPROVED", cls: "bg-emerald-100 text-emerald-800" },
  2: { label: "REVOKED", cls: "bg-rose-100 text-rose-800" },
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
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);

  // Limpa feedback obsoleto ao trocar de rede ou modo de execução (AUD7-04)
  useEffect(() => {
    setFeedback(null);
  }, [chainId, executionMode]);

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
          message: "Alteração administrativa confirmada on-chain pela carteira conectada.",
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
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Painel de Compliance &amp; Identidades Técnicas (W1..W9)
              </h3>
              <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-200">
                Zero PII On-Chain · LGPD
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Os apelidos <code className="font-mono">W1..W9</code> existem apenas na interface off-chain. Na blockchain, o{" "}
              <code className="font-mono">IdentityRegistry</code> armazena somente endereço EVM, status técnico, código ISO numérico, carência e validade KYC.
            </p>
          </div>

          <button
            type="button"
            onClick={() => simQuery.refetch()}
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            {simQuery.isFetching ? "Sincronizando…" : "Atualizar Estados"}
          </button>
        </div>

        {/* Controles Globais: Pausa EURt e Jurisdição 999 */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex items-center justify-between gap-3">
            <div className="text-xs">
              <div className="font-semibold text-slate-900">
                Pausa Emergencial do Ativo EURt
              </div>
              <div className="text-slate-600 mt-0.5">
                Estado atual:{" "}
                <strong
                  className={eurtPaused ? "text-rose-700" : "text-emerald-700"}
                >
                  {eurtPaused ? "PAUSADO (TOKEN_PAUSED)" : "ATIVO"}
                </strong>
              </div>
            </div>
            <button
              type="button"
              disabled={!canWriteAdmin || busyKey !== null}
              onClick={() =>
                runAdminAction(
                  "togglePause",
                  { action: "togglePause", token: "EURt", paused: !eurtPaused },
                  () =>
                    writeContractAsync({
                      chainId,
                      address: contracts.eurt!,
                      abi: RegulatedTokenAbi,
                      functionName: eurtPaused ? "unpause" : "pause",
                    }),
                  eurtPaused ? "EURt despausado!" : "EURt pausado!",
                )
              }
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer ${
                eurtPaused
                  ? "bg-emerald-600 hover:bg-emerald-700"
                  : "bg-rose-600 hover:bg-rose-700"
              }`}
            >
              {busyKey === "togglePause"
                ? "Executando…"
                : eurtPaused
                  ? "Despausar EURt"
                  : "Pausar EURt"}
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 flex items-center justify-between gap-3">
            <div className="text-xs">
              <div className="font-semibold text-slate-900">
                Política de Jurisdição Restrita (ISO 999)
              </div>
              <div className="text-slate-600 mt-0.5">
                Estado atual:{" "}
                <strong
                  className={
                    jur999Allowed ? "text-emerald-700" : "text-rose-700"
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
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 cursor-pointer ${
                jur999Allowed
                  ? "bg-rose-600 hover:bg-rose-700"
                  : "bg-indigo-600 hover:bg-indigo-700"
              }`}
            >
              {busyKey === "toggleJur999"
                ? "Executando…"
                : jur999Allowed
                  ? "Bloquear ISO 999"
                  : "Permitir ISO 999"}
            </button>
          </div>
        </div>
      </section>

      {/* Tabela Ao Vivo das 9 Carteiras Sintéticas */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3">Carteira (Sintética)</th>
                <th className="px-3 py-3">Status &amp; Elegibilidade</th>
                <th className="px-3 py-3">Jurisdição / Carência</th>
                <th className="px-3 py-3">Saldos (EURt · USDt · GBPt)</th>
                <th className="px-3 py-3">Escrow</th>
                <th className="px-4 py-3 text-right">Controles de Compliance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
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

                return (
                  <tr key={row.id} className="hover:bg-slate-50/70 align-top">
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{row.id}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {shortenAddress(row.address)}
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5 max-w-[180px]">
                        {row.meta?.role}
                      </div>
                    </td>

                    <td className="px-3 py-3 space-y-1">
                      <span
                        className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${statusMeta.cls}`}
                      >
                        {statusMeta.label}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            row.isEffectiveApproved
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-slate-100 text-slate-600"
                          }`}
                        >
                          Efetiva: {row.isEffectiveApproved ? "Sim" : "Não"}
                        </span>
                        {row.isKycExpired && (
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                            KYC Expirado
                          </span>
                        )}
                      </div>
                      {row.kycExpiresAt > 0n && (
                        <div className="text-[10px] text-slate-500">
                          Validade: {formatTimestampPtBr(row.kycExpiresAt)}
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-3 space-y-1">
                      <div className="font-medium text-slate-800">
                        {formatJurisdictionLabel(row.jurisdiction)}
                      </div>
                      <div className="text-[11px]">
                        Carência:{" "}
                        {lockupRemaining > 0n ? (
                          <span className="font-semibold text-amber-800">
                            {formatDurationPtBr(lockupRemaining)}
                          </span>
                        ) : (
                          <span className="text-slate-500">Liberada</span>
                        )}
                      </div>
                    </td>

                    <td className="px-3 py-3 font-mono text-[11px] space-y-0.5">
                      <div>
                        <span className="text-slate-500">EURt:</span>{" "}
                        <strong className="text-slate-900">
                          {formatTokenAmount(row.eurtBalance)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500">USDt:</span>{" "}
                        <strong className="text-slate-900">
                          {formatTokenAmount(row.usdtBalance)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500">GBPt:</span>{" "}
                        <strong className="text-slate-900">
                          {formatTokenAmount(row.gbptBalance)}
                        </strong>
                      </div>
                    </td>

                    <td className="px-3 py-3 font-mono text-[11px] space-y-0.5">
                      <div>
                        <span className="text-slate-500">EURt:</span>{" "}
                        <span className="text-indigo-800 font-semibold">
                          {formatTokenAmount(row.escrowedEurt)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">USDt:</span>{" "}
                        <span className="text-indigo-800 font-semibold">
                          {formatTokenAmount(row.escrowedUsdt)}
                        </span>
                      </div>
                    </td>

                    <td className="px-4 py-3 text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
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
                                    args: [row.address as Address, `DEMO_REVOKE_${row.id}`],
                                  }),
                                `${row.id} revogada no IdentityRegistry!`,
                              )
                            }
                            className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-rose-700 disabled:opacity-50 cursor-pointer"
                          >
                            Revogar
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
                                jurisdiction: defaultJur === 999 ? 76 : defaultJur,
                                lockupSeconds: 0,
                                kycDays: 365,
                              },
                              () => {
                                const expiry = getSafeActionNowTs() + 365n * 86_400n;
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
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
                        >
                          Aprovar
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
                              className="rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-800 hover:bg-indigo-100 disabled:opacity-50 cursor-pointer"
                            >
                              +365d KYC
                            </button>

                            <button
                              type="button"
                              disabled={!canWriteAdmin || busyKey !== null}
                              onClick={() => {
                                const apply = lockupRemaining === 0n;
                                const seconds = apply ? 12 * 86400 + 4 * 3600 : 0;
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
                                        apply ? getSafeActionNowTs() + BigInt(seconds) : 0n,
                                      ],
                                    }),
                                  apply
                                    ? `Carência de 12d 4h aplicada em ${row.id}!`
                                    : `Carência zerada em ${row.id}!`,
                                );
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
                            >
                              {lockupRemaining > 0n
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
