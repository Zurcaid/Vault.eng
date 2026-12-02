"use client";

import { useEffect } from "react";
import type { Address } from "viem";
import {
  ANVIL_CHAIN_ID,
  BASE_SEPOLIA_CHAIN_ID,
  CHAIN_METADATA,
  ETH_SEPOLIA_CHAIN_ID,
  SUPPORTED_CHAINS,
  type SupportedChainId,
} from "@/config/chains";
import { shortenAddress } from "@/lib/format";
import type {
  ExecutionMode,
  SandboxPersonaId,
  SandboxPersonaInfo,
} from "@/lib/protocol";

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

export function ExecutionDrawer({
  open,
  onOpenChange,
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
  // Fecha o painel com a tecla Esc
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, onOpenChange]);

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

  return (
    <>
      {/* Aba Flutuante Discreta na Borda Direita (visível quando recolhido em desktop) */}
      {!open && (
        <button
          type="button"
          onClick={() => onOpenChange(true)}
          aria-label="Abrir configurações de execução"
          aria-expanded={false}
          aria-controls="execution-settings-drawer"
          className="hidden md:inline-flex fixed right-0 top-24 z-40 items-center gap-2 rounded-l-xl border border-r-0 border-strong bg-surface px-3 py-2.5 text-[11px] font-semibold text-ink shadow-md backdrop-blur-md transition-all duration-200 hover:border-active hover:pr-4 cursor-pointer"
        >
          <span
            className={`h-2 w-2 rounded-full shrink-0 ${
              isBlockError
                ? "bg-danger"
                : executionMode === "sandbox" && sandboxEnabledForChain
                  ? "bg-gold"
                  : isWalletConnected
                    ? "bg-success"
                    : "bg-ink-muted"
            }`}
          />
          <SlidersIcon className="h-3.5 w-3.5 text-gold shrink-0" />
          <span className="font-mono tracking-tight">{compactSummary}</span>
        </button>
      )}

      {/* Backdrop sutil em telas menores para fechamento por toque */}
      {open && (
        <div
          aria-hidden="true"
          onClick={() => onOpenChange(false)}
          className="fixed inset-0 z-40 bg-black/35 backdrop-blur-[2px] sm:bg-transparent sm:backdrop-blur-none"
        />
      )}

      {/* Painel Lateral Direito Flutuante & Retrátil */}
      <aside
        id="execution-settings-drawer"
        role="dialog"
        aria-label="Configurações de Execução"
        aria-hidden={!open}
        className={`fixed right-3 left-3 sm:left-auto sm:right-4 top-[76px] sm:top-20 z-50 sm:w-[364px] max-h-[calc(100vh-5.75rem)] flex flex-col rounded-2xl vault-card border-strong transition-all duration-200 ease-out ${
          open
            ? "translate-x-0 opacity-100 pointer-events-auto"
            : "translate-x-5 opacity-0 pointer-events-none"
        }`}
        style={{ boxShadow: "var(--shadow-elevated)" }}
      >
        {/* Cabeçalho do Painel */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-subtle shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-gold-border bg-gold-soft text-gold shrink-0">
              <SlidersIcon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="font-serif text-lg font-semibold leading-tight text-ink truncate">
                Configurações de Execução
              </h2>
              <p className="text-[11px] font-mono text-ink-secondary truncate">
                {compactSummary}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="Fechar painel de configurações"
            title="Fechar (Esc)"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-subtle bg-elevated-soft text-ink-secondary hover:text-ink hover:border-active transition-colors cursor-pointer shrink-0"
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Corpo com Rolagem Independente */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* 1. MODO DE EXECUÇÃO */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-gold">
                1. Modo de Execução
              </span>
              {sandboxEnabledForChain && (
                <span className="rounded-full bg-gold-soft border border-gold-border px-2 py-0.5 text-[10px] font-semibold text-gold">
                  Sandbox Online
                </span>
              )}
            </div>

            <div className="space-y-2">
              {sandboxEnabledForChain && (
                <button
                  type="button"
                  onClick={() => onSelectMode("sandbox")}
                  className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition-all duration-150 cursor-pointer ${
                    executionMode === "sandbox"
                      ? "border-active bg-gold-soft ring-1 ring-gold/25"
                      : "border-subtle bg-elevated-soft hover:border-strong"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">
                      Modo Sandbox (Demo Instantânea)
                    </span>
                    <span
                      className={`h-2 w-2 rounded-full ${
                        executionMode === "sandbox" ? "bg-gold" : "bg-strong"
                      }`}
                    />
                  </div>
                  <p className="text-[11px] text-ink-secondary mt-0.5 leading-snug">
                    Assinaturas em rede de testes executadas via servidor, sem exigir MetaMask.
                  </p>
                </button>
              )}

              <button
                type="button"
                onClick={() => onSelectMode("wallet")}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition-all duration-150 cursor-pointer ${
                  executionMode === "wallet"
                    ? "border-active bg-gold-soft ring-1 ring-gold/25"
                    : "border-subtle bg-elevated-soft hover:border-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">
                    Carteira Própria (MetaMask)
                  </span>
                  <span
                    className={`h-2 w-2 rounded-full ${
                      executionMode === "wallet" ? "bg-gold" : "bg-strong"
                    }`}
                  />
                </div>
                <p className="text-[11px] text-ink-secondary mt-0.5 leading-snug">
                  Assine transações diretamente com sua carteira EVM conectada.
                </p>
              </button>

              <button
                type="button"
                onClick={() => onSelectMode("readonly")}
                className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition-all duration-150 cursor-pointer ${
                  executionMode === "readonly"
                    ? "border-active bg-gold-soft ring-1 ring-gold/25"
                    : "border-subtle bg-elevated-soft hover:border-strong"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-ink">
                    Somente Leitura
                  </span>
                  <span
                    className={`h-2 w-2 rounded-full ${
                      executionMode === "readonly" ? "bg-gold" : "bg-strong"
                    }`}
                  />
                </div>
                <p className="text-[11px] text-ink-secondary mt-0.5 leading-snug">
                  Auditoria pública de contratos, simulações pré-voo e eventos on-chain.
                </p>
              </button>
            </div>
          </section>

          {/* 2. PERSONA ATIVA (MODO SANDBOX) */}
          {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain && (
            <section className="space-y-2.5 pt-4 border-t border-subtle">
              <label
                htmlFor="drawer-sandbox-persona-select"
                className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-gold"
              >
                2. Persona Ativa (W1..W9 / ADMIN)
              </label>

              <select
                id="drawer-sandbox-persona-select"
                value={sandboxPersona}
                onChange={(e) =>
                  onSelectSandboxPersona(e.target.value as SandboxPersonaId)
                }
                className="vault-select w-full rounded-xl px-3 py-2.5 text-xs font-semibold"
              >
                {personasForChain.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({shortenAddress(p.address)})
                  </option>
                ))}
              </select>

              {activePersonaInfo && (
                <div className="vault-card-elevated rounded-xl px-3 py-2 text-[11px] space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink">
                      {activePersonaInfo.label}
                    </span>
                    <span className="font-mono text-ink-muted">
                      {shortenAddress(activePersonaInfo.address)}
                    </span>
                  </div>
                  <p className="text-ink-secondary leading-snug">
                    {activePersonaInfo.role}
                  </p>
                </div>
              )}
            </section>
          )}

          {/* 3. REDE BLOCKCHAIN (L2 / L1) + BLOCO SINCRONIZADO */}
          <section className="space-y-2.5 pt-4 border-t border-subtle">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-gold">
                {executionMode === "sandbox" && sandboxEnabledForChain
                  ? "3. Rede Blockchain (L2 / L1)"
                  : "2. Rede Blockchain (L2 / L1)"}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold border ${
                  isDeployed
                    ? "bg-success-soft text-success-text border-success-border"
                    : "bg-warning-soft text-warning-text border-warning-border"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isDeployed ? "bg-success" : "bg-warning"
                  }`}
                />
                {isDeployed ? "On-Chain Ativo" : "Aguardando Deploy"}
              </span>
            </div>

            <div className="space-y-1.5">
              {SUPPORTED_CHAINS.map((chain) => {
                const id = chain.id as SupportedChainId;
                const meta = CHAIN_METADATA[id];
                const isSelected = selectedChainId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onSelectChain(id)}
                    className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition-all duration-150 cursor-pointer flex items-center justify-between gap-2 ${
                      isSelected
                        ? "border-active bg-gold-soft ring-1 ring-gold/25"
                        : "border-subtle bg-elevated-soft hover:border-strong"
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-ink truncate">
                        {meta.shortLabel}
                      </div>
                      <div className="font-mono text-[10px] text-ink-muted mt-0.5">
                        Chain ID {meta.id} · {meta.tierBadge}
                      </div>
                    </div>
                    <span
                      className={`h-2 w-2 rounded-full shrink-0 ${
                        isSelected ? "bg-gold" : "bg-strong"
                      }`}
                    />
                  </button>
                );
              })}
            </div>

            {/* Indicador de Bloco Sincronizado */}
            <div
              className="vault-card-elevated rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
              title={`Leitura pública via RPC (${activeChainMeta.name})`}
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
                <span className="text-[11px] font-medium">
                  Bloco sincronizado
                </span>
              </div>
              <span className="font-mono font-semibold text-ink">
                {isBlockLoading
                  ? "…"
                  : isBlockError
                    ? "RPC offline"
                    : blockNumber !== undefined
                      ? `#${blockNumber.toLocaleString("pt-BR")}`
                      : "—"}
              </span>
            </div>
          </section>

          {/* 4. CONEXÃO METAMASK */}
          <section className="space-y-2.5 pt-4 border-t border-subtle">
            <span className="block text-[10px] font-semibold uppercase tracking-[0.14em] text-gold">
              {executionMode === "sandbox" && sandboxEnabledForChain
                ? "4. Conexão MetaMask"
                : "3. Conexão MetaMask"}
            </span>

            {isWalletConnected && connectedAddress ? (
              <div className="space-y-2.5">
                <div className="rounded-xl border border-success-border bg-success-soft px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-success-text">
                      Carteira Conectada
                    </div>
                    <div className="font-mono font-semibold text-ink mt-0.5 truncate">
                      {shortenAddress(connectedAddress)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onDisconnect}
                    className="rounded-lg border border-success-border bg-surface-solid/80 px-2.5 py-1 text-[11px] font-semibold text-success-text hover:opacity-85 cursor-pointer shrink-0"
                  >
                    Desconectar
                  </button>
                </div>

                {isWrongWalletChain && (
                  <button
                    type="button"
                    onClick={onSwitchChain}
                    disabled={isSwitching}
                    className="vault-btn-warning w-full rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-60 cursor-pointer"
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
                className="vault-btn-primary w-full rounded-xl px-3.5 py-2.5 text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {hasMounted && isConnecting
                  ? "Conectando MetaMask…"
                  : "Conectar MetaMask"}
              </button>
            )}

            {walletConnectErrorMessage && (
              <div className="rounded-xl border border-warning-border bg-warning-soft px-3 py-2.5 text-[11px] text-warning-text space-y-1.5">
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
                  {walletConnectErrorMessage}. Você pode continuar normalmente no Modo Sandbox ou Somente Leitura.
                </p>
              </div>
            )}
          </section>
        </div>

        {/* Rodapé discreto do Drawer */}
        <div className="px-5 py-2.5 border-t border-subtle text-[10px] text-ink-muted flex items-center justify-between shrink-0">
          <span>Zero PII On-Chain · Testnet</span>
          <span className="font-mono">Esc p/ fechar</span>
        </div>
      </aside>
    </>
  );
}
