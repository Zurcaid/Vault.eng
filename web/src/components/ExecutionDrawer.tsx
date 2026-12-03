"use client";

import { useCallback, useEffect, useRef } from "react";
import type { Address } from "viem";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  CHAIN_METADATA,
  ETH_SEPOLIA_CHAIN_ID,
  SUPPORTED_CHAINS,
  type SupportedChainId,
} from "@/config/chains";
import { sanitizeUiErrorMessage } from "@/lib/errorDecoder";
import { shortenAddress } from "@/lib/format";
import {
  formatPersonaRole,
  type ExecutionMode,
  type SandboxPersonaId,
  type SandboxPersonaInfo,
} from "@/lib/protocol";
import { useAdvancedData } from "./PreferencesProvider";

export function SlidersIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <line x1="4" y1="6" x2="20" y2="6" />
      <circle cx="9" cy="6" r="2" />
      <line x1="4" y1="12" x2="20" y2="12" />
      <circle cx="15" cy="12" r="2" />
      <line x1="4" y1="18" x2="20" y2="18" />
      <circle cx="11" cy="18" r="2" />
    </svg>
  );
}

function CloseIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

function PinIcon({ pinned, className }: { pinned: boolean; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={pinned ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function getChainTierCode(chainId: SupportedChainId): string {
  if (chainId === BASE_SEPOLIA_CHAIN_ID) return "L2";
  if (chainId === ETH_SEPOLIA_CHAIN_ID) return "L1";
  if (chainId === ANVIL_CHAIN_ID) return "Local";
  return `ID ${chainId}`;
}

export function formatExecutionSummary({
  hasMounted,
  executionMode,
  sandboxEnabledForChain,
  sandboxPersona,
  selectedChainId,
}: {
  hasMounted: boolean;
  executionMode: ExecutionMode;
  sandboxEnabledForChain: boolean;
  sandboxPersona: SandboxPersonaId;
  selectedChainId: SupportedChainId;
}): string {
  const tier = getChainTierCode(selectedChainId);
  if (!hasMounted) return `Leitura · ${tier}`;
  if (executionMode === "sandbox" && sandboxEnabledForChain) {
    return `Sandbox · ${sandboxPersona} · ${tier}`;
  }
  if (executionMode === "wallet") {
    return `MetaMask · ${tier}`;
  }
  return `Leitura · ${tier}`;
}

export interface ExecutionDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pinned: boolean;
  onTogglePin: () => void;
  hasMounted: boolean;
  selectedChainId: SupportedChainId;
  onSelectChain: (chainId: SupportedChainId) => void;
  isDeployed: boolean;
  blockNumber?: bigint;
  isBlockLoading: boolean;
  isBlockError: boolean;
  executionMode: ExecutionMode;
  onSelectMode: (mode: ExecutionMode) => void;
  sandboxEnabledForChain: boolean;
  sandboxPersona: SandboxPersonaId;
  onSelectSandboxPersona: (persona: SandboxPersonaId) => void;
  personasForChain: SandboxPersonaInfo[];
  isWalletConnected: boolean;
  connectedAddress?: Address;
  isWrongWalletChain: boolean;
  isConnecting: boolean;
  isSwitching: boolean;
  onConnectMetaMask: () => void;
  onDisconnect: () => void;
  onSwitchChain: () => void;
  walletConnectErrorMessage: string | null;
  onDismissWalletError: () => void;
}

const DESKTOP_BREAKPOINT_PX = 1024;
const EDGE_TRIGGER_THRESHOLD_PX = 28;
const AUTO_CLOSE_DELAY_MS = 320;

export function ExecutionDrawer({
  open,
  onOpenChange,
  pinned,
  onTogglePin,
  hasMounted,
  selectedChainId,
  onSelectChain,
  isDeployed,
  blockNumber,
  isBlockLoading,
  isBlockError,
  executionMode,
  onSelectMode,
  sandboxEnabledForChain,
  sandboxPersona,
  onSelectSandboxPersona,
  personasForChain,
  isWalletConnected,
  connectedAddress,
  isWrongWalletChain,
  isConnecting,
  isSwitching,
  onConnectMetaMask,
  onDisconnect,
  onSwitchChain,
  walletConnectErrorMessage,
  onDismissWalletError,
}: ExecutionDrawerProps) {
  const { advancedData, toggleAdvancedData } = useAdvancedData();
  const asideRef = useRef<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const isPointerInsideRef = useRef(false);
  const hasInteractiveFocusRef = useRef(false);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleAutoClose = useCallback(() => {
    clearCloseTimer();
    if (pinned) return;
    if (typeof window === "undefined" || window.innerWidth < DESKTOP_BREAKPOINT_PX) {
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      if (pinned || isPointerInsideRef.current || hasInteractiveFocusRef.current) {
        return;
      }
      const activeEl = document.activeElement;
      if (
        activeEl &&
        asideRef.current?.contains(activeEl) &&
        (activeEl.tagName === "SELECT" || activeEl.tagName === "INPUT")
      ) {
        return;
      }
      onOpenChange(false);
    }, AUTO_CLOSE_DELAY_MS);
  }, [clearCloseTimer, onOpenChange, pinned]);

  // Limpa timer ao desmontar ou fixar o painel
  useEffect(() => {
    if (pinned) {
      clearCloseTimer();
    }
    return () => clearCloseTimer();
  }, [pinned, clearCloseTimer]);

  // Abertura automática por proximidade do mouse na borda direita em desktop (>= 1024px)
  useEffect(() => {
    const handleMouseMove = (event: MouseEvent) => {
      if (window.innerWidth < DESKTOP_BREAKPOINT_PX) return;
      const distFromRight = window.innerWidth - event.clientX;
      if (distFromRight <= EDGE_TRIGGER_THRESHOLD_PX) {
        clearCloseTimer();
        if (!open) {
          onOpenChange(true);
        }
      }
    };

    window.addEventListener("mousemove", handleMouseMove, { passive: true });
    return () => window.removeEventListener("mousemove", handleMouseMove);
  }, [open, onOpenChange, clearCloseTimer]);

  // Fecha o painel com a tecla Esc (respeitando acessibilidade)
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        clearCloseTimer();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange, clearCloseTimer]);

  const activeChainMeta = CHAIN_METADATA[selectedChainId];
  const activePersonaInfo = personasForChain.find(
    (p) => p.id === sandboxPersona,
  );
  const compactSummary = formatExecutionSummary({
    hasMounted,
    executionMode,
    sandboxEnabledForChain,
    sandboxPersona,
    selectedChainId,
  });

  const displayWalletError = walletConnectErrorMessage
    ? sanitizeUiErrorMessage(walletConnectErrorMessage, advancedData)
    : null;

  return (
    <>
      {/* Zona Sensível Discreta na Borda Direita (desktop) */}
      <div
        aria-hidden="true"
        onMouseEnter={() => {
          clearCloseTimer();
          if (!open) onOpenChange(true);
        }}
        className="hidden lg:block fixed top-0 right-0 h-screen w-5 z-30"
      />

      {/* Aba Lateral Discreta na Borda Direita (visível quando recolhido em desktop) */}
      {!open && (
        <button
          type="button"
          onClick={() => {
            clearCloseTimer();
            onOpenChange(true);
          }}
          onMouseEnter={() => {
            clearCloseTimer();
            onOpenChange(true);
          }}
          aria-label="Abrir painel lateral de configurações"
          aria-expanded={false}
          aria-controls="execution-settings-drawer"
          className="hidden lg:inline-flex fixed right-0 top-28 z-40 items-center gap-2 rounded-l-xl border border-r-0 border-strong bg-surface px-3.5 py-3 text-xs font-semibold text-ink shadow-md backdrop-blur-md transition-all duration-200 hover:border-active hover:pr-4.5 cursor-pointer"
        >
          <span
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${
              isBlockError
                ? "bg-danger"
                : executionMode === "sandbox" && sandboxEnabledForChain
                  ? "bg-gold"
                  : isWalletConnected
                    ? "bg-success"
                    : "bg-ink-muted"
            }`}
          />
          <SlidersIcon className="h-4 w-4 text-gold shrink-0" />
          <span className="font-mono tracking-tight">{compactSummary}</span>
        </button>
      )}

      {/* Painel Lateral Direito — ZERO backdrop bloqueador; layout Push em desktop */}
      <aside
        ref={asideRef}
        id="execution-settings-drawer"
        aria-label="Configurações de Execução"
        aria-hidden={!open}
        onMouseEnter={() => {
          isPointerInsideRef.current = true;
          clearCloseTimer();
        }}
        onMouseLeave={() => {
          isPointerInsideRef.current = false;
          scheduleAutoClose();
        }}
        onFocusCapture={(e) => {
          if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") {
            hasInteractiveFocusRef.current = true;
            clearCloseTimer();
          }
        }}
        onBlurCapture={(e) => {
          if (e.target.tagName === "SELECT" || e.target.tagName === "INPUT") {
            hasInteractiveFocusRef.current = false;
            if (!isPointerInsideRef.current) {
              scheduleAutoClose();
            }
          }
        }}
        className={`fixed top-[72px] bottom-0 right-0 lg:top-0 z-50 w-[min(92vw,340px)] lg:w-80 flex flex-col border-l border-strong bg-surface-solid/95 backdrop-blur-xl transition-transform duration-250 ease-out ${
          open
            ? "translate-x-0 pointer-events-auto"
            : "translate-x-full pointer-events-none"
        }`}
        style={{ boxShadow: open ? "var(--shadow-elevated)" : "none" }}
      >
        {/* Cabeçalho do Painel */}
        <div className="flex items-center justify-between gap-2.5 px-4 py-4 border-b border-subtle shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-gold-border bg-gold-soft text-gold shrink-0">
              <SlidersIcon className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0">
              <h2 className="font-serif text-xl font-semibold leading-tight text-ink truncate">
                Configurações
              </h2>
              <p className="text-xs font-mono text-ink-secondary truncate mt-0.5">
                {compactSummary}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Botão Fixar / Desafixar (Desktop) */}
            <button
              type="button"
              onClick={onTogglePin}
              aria-pressed={pinned}
              aria-label={pinned ? "Desafixar painel lateral" : "Fixar painel lateral aberto"}
              title={pinned ? "Desafixar painel (voltar a fechar ao sair o mouse)" : "Fixar painel aberto"}
              className={`hidden lg:inline-flex h-9 w-9 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                pinned
                  ? "border-active bg-gold-soft text-gold"
                  : "border-subtle bg-elevated-soft text-ink-secondary hover:text-ink hover:border-active"
              }`}
            >
              <PinIcon pinned={pinned} className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => {
                clearCloseTimer();
                onOpenChange(false);
              }}
              aria-label="Fechar painel de configurações"
              title="Fechar (Esc)"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-subtle bg-elevated-soft text-ink-secondary hover:text-ink hover:border-active transition-colors cursor-pointer"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Corpo com Rolagem Independente */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
          {/* DADOS AVANÇADOS (MODO USUÁRIO COMUM VS. TÉCNICO) */}
          <section className="vault-card-elevated rounded-xl p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <span className="block text-sm font-semibold text-ink">
                  Dados Avançados
                </span>
                <span className="block text-xs text-ink-secondary mt-0.5">
                  {advancedData
                    ? "Modo técnico ativo"
                    : "Visão executiva simplificada"}
                </span>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={advancedData}
                aria-label="Alternar exibição de Dados Avançados"
                onClick={toggleAdvancedData}
                className={`relative box-border inline-flex h-7 w-13 shrink-0 items-center rounded-full border transition-colors duration-200 cursor-pointer ${
                  advancedData
                    ? "border-active bg-gold-soft"
                    : "border-strong bg-elevated"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1/2 -translate-y-1/2 h-5 w-5 rounded-full border shadow-xs transition-[left,background-color] duration-200 ease-out ${
                    advancedData
                      ? "left-[calc(100%-3px-1.25rem)] bg-gold border-gold-border"
                      : "left-[3px] bg-surface-solid border-strong"
                  }`}
                />
              </button>
            </div>
            <p className="text-xs text-ink-secondary leading-relaxed">
              {advancedData
                ? "Exibindo endereços hexadecimais, funções de contrato, bitmasks, blocos e hashes técnicos."
                : "Ative para visualizar endereços 0x, chamadas Solidity, bitmasks, blocos e detalhes de engenharia."}
            </p>
          </section>

          {/* 1. MODO DE EXECUÇÃO */}
          <section className="space-y-2.5 pt-2 border-t border-subtle">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-[0.12em] text-gold">
                1. Modo de Execução
              </span>
              {sandboxEnabledForChain && (
                <span className="rounded-full bg-gold-soft border border-gold-border px-2.5 py-0.5 text-xs font-semibold text-gold">
                  Sandbox Online
                </span>
              )}
            </div>

            <div className="space-y-2">
              {sandboxEnabledForChain && (
                <button
                  type="button"
                  onClick={() => onSelectMode("sandbox")}
                  className={`w-full rounded-xl border px-3.5 py-3 text-left transition-all duration-150 cursor-pointer ${
                    executionMode === "sandbox"
                      ? "border-active bg-gold-soft ring-1 ring-gold/25"
                      : "border-subtle bg-elevated-soft hover:border-strong"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-ink">
                      Modo Sandbox (Demo)
                    </span>
                    <span
                      className={`h-2.5 w-2.5 rounded-full ${
                        executionMode === "sandbox" ? "bg-gold" : "bg-strong"
                      }`}
                    />
                  </div>
                  <p className="text-xs text-ink-secondary mt-1 leading-snug">
                    Assinaturas em rede de testes executadas automaticamente, sem exigir MetaMask.
                  </p>
                </button>
              )}

              <button
                type="button"
                onClick={() => onSelectMode("wallet")}
                className={`w-full rounded-xl border px-3.5 py-3 text-left transition-all duration-150 cursor-pointer ${
                  executionMode === "wallet"
                    ? "border-active bg-gold-soft ring-1 ring-gold/25"
                    : "border-subtle bg-elevated-soft hover:border-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">
                    Carteira Própria (MetaMask)
                  </span>
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      executionMode === "wallet" ? "bg-gold" : "bg-strong"
                    }`}
                  />
                </div>
                <p className="text-xs text-ink-secondary mt-1 leading-snug">
                  Assine transações diretamente com sua carteira EVM conectada.
                </p>
              </button>

              <button
                type="button"
                onClick={() => onSelectMode("readonly")}
                className={`w-full rounded-xl border px-3.5 py-3 text-left transition-all duration-150 cursor-pointer ${
                  executionMode === "readonly"
                    ? "border-active bg-gold-soft ring-1 ring-gold/25"
                    : "border-subtle bg-elevated-soft hover:border-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-ink">
                    Somente Leitura
                  </span>
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${
                      executionMode === "readonly" ? "bg-gold" : "bg-strong"
                    }`}
                  />
                </div>
                <p className="text-xs text-ink-secondary mt-1 leading-snug">
                  Consulta pública de simulações, regras de compliance e auditoria.
                </p>
              </button>
            </div>
          </section>

          {/* 2. PERSONA ATIVA (MODO SANDBOX) */}
          {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain && (
            <section className="space-y-2.5 pt-4 border-t border-subtle">
              <label
                htmlFor="drawer-sandbox-persona-select"
                className="block text-xs font-semibold uppercase tracking-[0.12em] text-gold"
              >
                2. Persona Ativa
              </label>

              <select
                id="drawer-sandbox-persona-select"
                value={sandboxPersona}
                onChange={(e) =>
                  onSelectSandboxPersona(e.target.value as SandboxPersonaId)
                }
                className="vault-select w-full min-h-[42px] rounded-xl px-3.5 py-2.5 text-sm font-semibold"
              >
                {personasForChain.map((p) => (
                  <option key={p.id} value={p.id}>
                    {advancedData
                      ? `${p.label} (${shortenAddress(p.address)})`
                      : p.label}
                  </option>
                ))}
              </select>

              {activePersonaInfo && (
                <div className="vault-card-elevated rounded-xl px-3.5 py-2.5 text-xs space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {activePersonaInfo.label}
                    </span>
                    {advancedData && (
                      <span className="font-mono text-ink-muted">
                        {shortenAddress(activePersonaInfo.address)}
                      </span>
                    )}
                  </div>
                  <p className="text-ink-secondary leading-snug">
                    {formatPersonaRole(activePersonaInfo.role, advancedData)}
                  </p>
                </div>
              )}
            </section>
          )}

          {/* 3. REDE BLOCKCHAIN + SINCRONIZAÇÃO */}
          <section className="space-y-2.5 pt-4 border-t border-subtle">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-[0.12em] text-gold">
                {executionMode === "sandbox" && sandboxEnabledForChain
                  ? "3. Rede"
                  : "2. Rede"}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                  isDeployed
                    ? "bg-success-soft text-success-text border-success-border"
                    : "bg-warning-soft text-warning-text border-warning-border"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isDeployed ? "bg-success" : "bg-warning"
                  }`}
                />
                {isDeployed ? "Ativa" : "Aguardando"}
              </span>
            </div>

            <div className="space-y-2">
              {SUPPORTED_CHAINS.map((chain) => {
                const id = chain.id as SupportedChainId;
                const meta = CHAIN_METADATA[id];
                const isSelected = selectedChainId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSelectChain(id)}
                    className={`w-full rounded-xl border px-3.5 py-3 text-left transition-all duration-150 cursor-pointer flex items-center justify-between gap-2 ${
                      isSelected
                        ? "border-active bg-gold-soft ring-1 ring-gold/25"
                        : "border-subtle bg-elevated-soft hover:border-strong"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-ink truncate">
                        {meta.shortLabel}
                      </div>
                      <div className="text-xs text-ink-muted mt-0.5">
                        {advancedData
                          ? `Chain ID ${meta.id} · ${meta.tierBadge}`
                          : meta.tierBadge}
                      </div>
                    </div>
                    <span
                      className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                        isSelected ? "bg-gold" : "bg-strong"
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            {/* Indicador de Sincronização / Bloco */}
            <div
              className="vault-card-elevated rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
              title={`Leitura pública na rede ${activeChainMeta.name}`}
            >
              <div className="flex items-center gap-2 text-ink-secondary">
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    isBlockError
                      ? "bg-danger"
                      : blockNumber !== undefined
                        ? "bg-success animate-pulse"
                        : "bg-warning"
                  }`}
                />
                <span className="font-medium">
                  {advancedData ? "Bloco sincronizado" : "Status da rede"}
                </span>
              </div>
              <span className="font-mono font-semibold text-ink">
                {isBlockLoading
                  ? "Sincronizando…"
                  : isBlockError
                    ? "Indisponível"
                    : advancedData
                      ? blockNumber !== undefined
                        ? `#${blockNumber.toLocaleString("pt-BR")}`
                        : "—"
                      : blockNumber !== undefined
                        ? "Online"
                        : "—"}
              </span>
            </div>
          </section>

          {/* 4. CONEXÃO METAMASK */}
          <section className="space-y-2.5 pt-4 border-t border-subtle">
            <span className="block text-xs font-semibold uppercase tracking-[0.12em] text-gold">
              {executionMode === "sandbox" && sandboxEnabledForChain
                ? "4. Carteira Externa"
                : "3. Carteira Externa"}
            </span>

            {isWalletConnected && connectedAddress ? (
              <div className="space-y-2.5">
                <div className="rounded-xl border border-success-border bg-success-soft px-3.5 py-3 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-success-text">
                      Carteira Conectada
                    </div>
                    {advancedData && (
                      <div className="font-mono font-semibold text-ink mt-0.5 truncate">
                        {shortenAddress(connectedAddress)}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={onDisconnect}
                    className="rounded-lg border border-success-border bg-surface-solid/80 px-3 py-1.5 text-xs font-semibold text-success-text hover:opacity-85 cursor-pointer shrink-0"
                  >
                    Desconectar
                  </button>
                </div>

                {isWrongWalletChain && (
                  <button
                    type="button"
                    onClick={onSwitchChain}
                    disabled={isSwitching}
                    className="vault-btn-warning w-full min-h-[42px] rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-60 cursor-pointer"
                  >
                    {isSwitching
                      ? "Trocando rede na carteira…"
                      : `Trocar carteira para ${activeChainMeta.name}`}
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={onConnectMetaMask}
                disabled={!hasMounted || isConnecting}
                className="vault-btn-primary w-full min-h-[42px] rounded-xl px-4 py-2.5 text-sm font-semibold disabled:opacity-60 cursor-pointer"
              >
                {hasMounted && isConnecting
                  ? "Conectando MetaMask…"
                  : "Conectar MetaMask"}
              </button>
            )}

            {displayWalletError && (
              <div className="rounded-xl border border-warning-border bg-warning-soft px-3.5 py-3 text-xs text-warning-text space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <strong className="font-semibold text-ink">
                    Extensão não detectada
                  </strong>
                  <button
                    type="button"
                    onClick={onDismissWalletError}
                    className="underline font-semibold hover:opacity-80 cursor-pointer"
                  >
                    Fechar
                  </button>
                </div>
                <p className="leading-relaxed text-ink-secondary">
                  {displayWalletError} Você pode continuar normalmente no Modo Sandbox ou Somente Leitura.
                </p>
              </div>
            )}
          </section>
        </div>

        {/* Rodapé discreto do Drawer */}
        <div className="px-4 py-3 border-t border-subtle text-xs text-ink-muted flex items-center justify-between shrink-0">
          <span>Zero PII · Testnet</span>
          <span className="hidden lg:inline">
            {pinned ? "Fixado" : "Auto-oculta ao sair"}
          </span>
        </div>
      </aside>
    </>
  );
}
