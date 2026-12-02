"use client";

import type { Address, Hash } from "viem";
import type { TranslatedFailureItem } from "@rwa/shared";
import { CHAIN_METADATA, type SupportedChainId } from "@/config/chains";
import { getExplorerTxUrl } from "@/config/contracts";
import { shortenHash } from "@/lib/format";
import type { ExecutionMode, SandboxPersonaId } from "@/lib/protocol";

export interface TabCommonProps {
  chainId: SupportedChainId;
  executionMode: ExecutionMode;
  sandboxEnabledForChain: boolean;
  sandboxPersona: SandboxPersonaId;
  onSelectSandboxPersona: (persona: SandboxPersonaId) => void;
  connectedAddress?: Address;
  walletChainId?: number;
  refreshNonce: number;
  onRefreshGlobal: () => void;
}

export interface ActionFeedbackState {
  kind: "success" | "reverted" | "error" | "info";
  title: string;
  message: string;
  txHash?: Hash | null;
  approvalTxHash?: Hash | null;
  explorerUrl?: string | null;
  decodedError?: TranslatedFailureItem | null;
  errorName?: string | null;
}

export function EmptyDeploymentNotice({
  chainId,
  moduleName,
}: {
  chainId: SupportedChainId;
  moduleName: string;
}) {
  const meta = CHAIN_METADATA[chainId];
  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-6 text-sm text-amber-950 space-y-2">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-2.5 w-2.5 rounded-full bg-amber-500" />
        <h3 className="font-semibold">
          {moduleName}: aguardando publicação dos contratos em {meta.name} (Chain ID {meta.id})
        </h3>
      </div>
      <p className="text-xs text-amber-900 leading-relaxed">
        Nenhum endereço oficial está sincronizado em{" "}
        <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">
          web/src/config/deployments.generated.ts
        </code>{" "}
        para esta rede. Troque para uma rede com deploy ativo no seletor acima ou execute os scripts de deploy +{" "}
        <code className="rounded bg-amber-100 px-1 py-0.5 font-mono">
          npm run sync:deployments
        </code>
        .
      </p>
    </div>
  );
}

export function ActionFeedbackCard({
  feedback,
  chainId,
  onDismiss,
}: {
  feedback: ActionFeedbackState;
  chainId: SupportedChainId;
  onDismiss?: () => void;
}) {
  const styles = {
    success: "border-emerald-200 bg-emerald-50/80 text-emerald-950",
    reverted: "border-rose-300 bg-rose-50 text-rose-950",
    error: "border-amber-300 bg-amber-50 text-amber-950",
    info: "border-indigo-200 bg-indigo-50 text-indigo-950",
  }[feedback.kind];

  const badgeStyles = {
    success: "bg-emerald-600 text-white",
    reverted: "bg-rose-700 text-white",
    error: "bg-amber-600 text-white",
    info: "bg-indigo-600 text-white",
  }[feedback.kind];

  const badgeLabel = {
    success: "CONFIRMADA ON-CHAIN",
    reverted: "REVERTED ON-CHAIN (status = 0)",
    error: "RECUSADA / BLOQUEADA",
    info: "EM ANDAMENTO",
  }[feedback.kind];

  const resolvedExplorerUrl =
    feedback.explorerUrl ??
    (feedback.txHash ? getExplorerTxUrl(chainId, feedback.txHash) : null);

  return (
    <div className={`rounded-2xl border p-4 text-xs space-y-2.5 ${styles}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold tracking-wide ${badgeStyles}`}
          >
            {badgeLabel}
          </span>
          <strong className="text-sm font-semibold">{feedback.title}</strong>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="text-[11px] font-medium underline opacity-75 hover:opacity-100 cursor-pointer"
          >
            Fechar
          </button>
        )}
      </div>

      <p className="leading-relaxed">{feedback.message}</p>

      {feedback.decodedError && (
        <div className="rounded-xl border border-current/15 bg-white/80 p-3 text-slate-900 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="font-semibold text-rose-900">
              {feedback.decodedError.titlePtBr}
            </span>
            <span className="font-mono text-[11px] text-slate-600">
              {feedback.errorName ?? feedback.decodedError.customErrorName ?? feedback.decodedError.id}
            </span>
          </div>
          <p className="text-slate-700">{feedback.decodedError.messagePtBr}</p>
          <p className="font-medium text-slate-900">
            Ação sugerida: {feedback.decodedError.actionPtBr}
          </p>
        </div>
      )}

      {(feedback.txHash || feedback.approvalTxHash) && (
        <div className="flex flex-wrap items-center gap-3 pt-1 font-mono text-[11px]">
          {feedback.approvalTxHash && (
            <span className="rounded bg-white/70 px-2 py-0.5 border border-current/15">
              Approve: {shortenHash(feedback.approvalTxHash)}
            </span>
          )}
          {feedback.txHash && (
            <span className="rounded bg-white/70 px-2 py-0.5 border border-current/15">
              Tx: {shortenHash(feedback.txHash)}
            </span>
          )}
          {resolvedExplorerUrl && (
            <a
              href={resolvedExplorerUrl}
              target="_blank"
              rel="noreferrer"
              className="font-sans font-semibold underline hover:opacity-80"
            >
              Ver transação no explorador ↗
            </a>
          )}
        </div>
      )}
    </div>
  );
}
