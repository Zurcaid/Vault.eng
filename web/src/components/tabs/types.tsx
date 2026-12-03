"use client";

import type { Address, Hash } from "viem";
import type { TranslatedFailureItem } from "@rwa/shared";
import { CHAIN_METADATA, type SupportedChainId } from "@/config/chains";
import { getExplorerTxUrl } from "@/config/contracts";
import { shortenHash } from "@/lib/format";
import type { ExecutionMode, SandboxPersonaId } from "@/lib/protocol";
import { useAdvancedData } from "../PreferencesProvider";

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
  const { advancedData } = useAdvancedData();
  const meta = CHAIN_METADATA[chainId];
  return (
    <div className="vault-card rounded-2xl border-warning-border bg-warning-soft p-6 text-sm text-warning-text space-y-3">
      <div className="flex items-center gap-2.5">
        <span className="inline-flex h-2.5 w-2.5 rounded-full bg-warning shrink-0" />
        <h3 className="font-serif text-xl font-semibold text-ink">
          {moduleName}: aguardando publicação dos contratos em {meta.name}
          {advancedData ? ` (Chain ID ${meta.id})` : ""}
        </h3>
      </div>
      <p className="text-sm text-ink-secondary leading-relaxed">
        {advancedData ? (
          <>
            Nenhum endereço oficial está sincronizado em{" "}
            <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-ink border border-subtle">
              web/src/config/deployments.generated.ts
            </code>{" "}
            para esta rede. Troque para uma rede com deploy ativo no painel
            lateral ou execute os scripts de deploy +{" "}
            <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-ink border border-subtle">
              npm run sync:deployments
            </code>
            .
          </>
        ) : (
          "Esta rede ainda não possui contratos publicados. Selecione a rede principal Base Sepolia no painel lateral de configurações."
        )}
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
  const { advancedData } = useAdvancedData();

  const styles = {
    success: "border-success-border bg-success-soft text-success-text",
    reverted: "border-danger-border bg-danger-soft text-danger-text",
    error: "border-warning-border bg-warning-soft text-warning-text",
    info: "border-gold-border bg-gold-soft text-gold",
  }[feedback.kind];

  const badgeStyles = {
    success: "vault-btn-success",
    reverted: "vault-btn-danger",
    error: "vault-btn-warning",
    info: "vault-btn-gold",
  }[feedback.kind];

  const badgeLabel = advancedData
    ? {
        success: "CONFIRMADA ON-CHAIN",
        reverted: "REVERTED ON-CHAIN (status = 0)",
        error: "RECUSADA / BLOQUEADA",
        info: "EM ANDAMENTO",
      }[feedback.kind]
    : {
        success: "CONFIRMADA",
        reverted: "BLOQUEADA NA REDE",
        error: "RECUSADA",
        info: "EM ANDAMENTO",
      }[feedback.kind];

  const resolvedExplorerUrl =
    feedback.explorerUrl ??
    (feedback.txHash ? getExplorerTxUrl(chainId, feedback.txHash) : null);

  return (
    <div
      className={`rounded-2xl border p-5 text-sm space-y-3.5 backdrop-blur-md ${styles}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-bold tracking-wider ${badgeStyles}`}
          >
            {badgeLabel}
          </span>
          <strong className="text-base font-semibold text-ink">
            {feedback.title}
          </strong>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="text-xs sm:text-sm font-semibold underline opacity-80 hover:opacity-100 cursor-pointer"
          >
            Fechar
          </button>
        )}
      </div>

      <p className="text-sm leading-relaxed text-ink-secondary">
        {feedback.message}
      </p>

      {feedback.decodedError && (
        <div className="rounded-xl border border-subtle bg-surface-solid/90 p-4 text-ink space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm sm:text-base font-semibold text-danger-text">
              {feedback.decodedError.titlePtBr}
            </span>
            {advancedData ? (
              <span className="font-mono text-xs text-ink-muted">
                {feedback.errorName ??
                  feedback.decodedError.customErrorName ??
                  feedback.decodedError.id}
              </span>
            ) : (
              <span className="text-xs font-medium text-ink-muted">
                {feedback.decodedError.ruleName}
              </span>
            )}
          </div>
          <p className="text-sm text-ink-secondary leading-relaxed">
            {feedback.decodedError.messagePtBr}
          </p>
          <p className="text-sm font-medium text-ink">
            Ação sugerida: {feedback.decodedError.actionPtBr}
          </p>
        </div>
      )}

      {(feedback.txHash || feedback.approvalTxHash || resolvedExplorerUrl) && (
        <div className="flex flex-wrap items-center gap-2.5 pt-1 text-xs sm:text-sm">
          {advancedData && feedback.approvalTxHash && (
            <span className="font-mono rounded-md bg-surface-solid/80 px-2.5 py-1 border border-subtle text-ink text-xs">
              Approve: {shortenHash(feedback.approvalTxHash)}
            </span>
          )}
          {advancedData && feedback.txHash && (
            <span className="font-mono rounded-md bg-surface-solid/80 px-2.5 py-1 border border-subtle text-ink text-xs">
              Tx: {shortenHash(feedback.txHash)}
            </span>
          )}
          {resolvedExplorerUrl && (
            <a
              href={resolvedExplorerUrl}
              target="_blank"
              rel="noreferrer"
              className="font-sans font-semibold text-gold hover:text-gold-hover underline underline-offset-2"
            >
              {advancedData
                ? "Ver transação no explorador ↗"
                : "Ver comprovante público ↗"}
            </a>
          )}
        </div>
      )}
    </div>
  );
}
