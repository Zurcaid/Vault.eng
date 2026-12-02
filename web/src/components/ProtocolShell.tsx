"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  useAccount,
  useBlockNumber,
  useConnect,
  useDisconnect,
  useSwitchChain,
} from "wagmi";
import {
  CHAIN_METADATA,
  SUPPORTED_CHAINS,
  getDefaultChainId,
  type SupportedChainId,
} from "@/config/chains";
import {
  getContractsForChain,
  getDemoWalletsForChain,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { shortenAddress } from "@/lib/format";
import type {
  ExecutionMode,
  SandboxPersonaId,
  SandboxStatusResponse,
} from "@/lib/protocol";
import { useTheme } from "./ThemeProvider";
import { AuditAndProofsTab } from "./tabs/AuditAndProofsTab";
import { ComplianceSimulatorTab } from "./tabs/ComplianceSimulatorTab";
import { DirectTransferTab } from "./tabs/DirectTransferTab";
import { SecondaryMarketTab } from "./tabs/SecondaryMarketTab";

type TabId = "transfer" | "market" | "simulator" | "audit";

const DAPP_TABS: readonly {
  id: TabId;
  label: string;
  shortLabel: string;
  subtitle: string;
}[] = [
  {
    id: "transfer",
    label: "Transferência Direta",
    shortLabel: "Transferência Direta",
    subtitle: "Pré-voo multi-falha em tempo real & Teste de Burla on-chain",
  },
  {
    id: "market",
    label: "Mercado Secundário",
    shortLabel: "Mercado Secundário",
    subtitle: "Corredor Ganha-Ganha, livro de ofertas & liquidação atômica DvP",
  },
  {
    id: "simulator",
    label: "Simulador de Compliance",
    shortLabel: "Simulador de Compliance",
    subtitle: "Identidades técnicas W1..W9 (Zero PII) & governança emergencial",
  },
  {
    id: "audit",
    label: "Auditoria, Provas & Lastro",
    shortLabel: "Auditoria & Lastro",
    subtitle: "Prova de reservas, evidências criptográficas & trilha de eventos",
  },
] as const;

const emptySubscribe = () => () => {};

function useHasMounted(): boolean {
  return useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
}

function SunIcon({ className }: { className?: string }) {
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
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2.2M12 19.8V22M4.93 4.93l1.56 1.56M17.51 17.51l1.56 1.56M2 12h2.2M19.8 12H22M4.93 19.07l1.56-1.56M17.51 6.49l1.56-1.56" />
    </svg>
  );
}

function MoonIcon({ className }: { className?: string }) {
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
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

function MenuIcon({ open, className }: { open: boolean; className?: string }) {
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
      {open ? (
        <>
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </>
      ) : (
        <>
          <path d="M4 7h16" />
          <path d="M4 12h16" />
          <path d="M4 17h16" />
        </>
      )}
    </svg>
  );
}

export function ProtocolShell() {
  const hasMounted = useHasMounted();
  const { theme, mounted: themeMounted, toggleTheme } = useTheme();
  const [selectedChainId, setSelectedChainId] = useState<SupportedChainId>(
    () => getDefaultChainId(),
  );
  const [activeTab, setActiveTab] = useState<TabId>("transfer");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("readonly");
  const [userPickedMode, setUserPickedMode] = useState(false);
  const [walletConnectAttempted, setWalletConnectAttempted] = useState(false);
  const [sandboxPersona, setSandboxPersona] = useState<SandboxPersonaId>("W1");
  const [refreshNonce, setRefreshNonce] = useState(0);

  const { address, chainId: walletChainId, isConnected } = useAccount();
  const {
    connectors,
    connect,
    reset: resetConnect,
    isPending: isConnecting,
    error: connectError,
  } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();

  // Consulta server-side se o Modo Sandbox está ativo (nunca lê segredos no cliente)
  const sandboxStatusQuery = useQuery<SandboxStatusResponse>({
    queryKey: ["sandbox-status"],
    staleTime: 30_000,
    retry: 1,
    queryFn: async () => {
      const res = await fetch("/api/sandbox/status", { cache: "no-store" });
      if (!res.ok) {
        return { enabled: false, allowedChains: [], personasByChain: {} };
      }
      return (await res.json()) as SandboxStatusResponse;
    },
  });

  const sandboxEnabledGlobal = Boolean(
    hasMounted && sandboxStatusQuery.data?.enabled,
  );
  const sandboxEnabledForChain = Boolean(
    sandboxEnabledGlobal &&
      sandboxStatusQuery.data?.allowedChains.includes(selectedChainId),
  );
  const personasForChain = useMemo(
    () => sandboxStatusQuery.data?.personasByChain[selectedChainId] ?? [],
    [sandboxStatusQuery.data, selectedChainId],
  );

  // Seleciona Modo Sandbox automaticamente quando disponível na rede ativa (se o usuário ainda não escolheu manualmente)
  useEffect(() => {
    if (!hasMounted || userPickedMode) return;
    if (sandboxEnabledForChain) {
      setExecutionMode("sandbox");
    } else if (isConnected && address) {
      setExecutionMode("wallet");
    } else {
      setExecutionMode("readonly");
    }
  }, [hasMounted, userPickedMode, sandboxEnabledForChain, isConnected, address]);

  // Se o usuário estiver em Sandbox e trocar para uma rede sem Sandbox ativo, cai graciosamente para Somente Leitura
  useEffect(() => {
    if (
      hasMounted &&
      executionMode === "sandbox" &&
      sandboxStatusQuery.isFetched &&
      !sandboxEnabledForChain
    ) {
      setExecutionMode(isConnected ? "wallet" : "readonly");
    }
  }, [
    hasMounted,
    executionMode,
    sandboxStatusQuery.isFetched,
    sandboxEnabledForChain,
    isConnected,
  ]);

  // Limpa aviso de erro de conexão caso o usuário conecte ou saia do modo Carteira Própria
  useEffect(() => {
    if (isConnected || executionMode !== "wallet") {
      setWalletConnectAttempted(false);
    }
  }, [isConnected, executionMode]);

  // Leitura ao vivo do bloco atual sem exigir carteira conectada
  const {
    data: rawBlockNumber,
    isLoading: rawIsBlockLoading,
    isError: rawIsBlockError,
  } = useBlockNumber({
    chainId: selectedChainId,
    query: {
      refetchInterval: 12_000,
    },
  });

  const blockNumber = hasMounted ? rawBlockNumber : undefined;
  const isBlockLoading = hasMounted ? rawIsBlockLoading : true;
  const isBlockError = hasMounted ? rawIsBlockError : false;

  const isWalletConnected = hasMounted && isConnected && Boolean(address);
  const activeChainMeta = CHAIN_METADATA[selectedChainId];
  const contracts = getContractsForChain(selectedChainId);
  const demoWallets = getDemoWalletsForChain(selectedChainId);
  const isDeployed = isCoreProtocolDeployed(selectedChainId);
  const isWrongWalletChain =
    isWalletConnected && walletChainId !== selectedChainId;

  const activeTabMeta =
    DAPP_TABS.find((t) => t.id === activeTab) ?? DAPP_TABS[0];

  const handleSelectChain = (targetId: SupportedChainId) => {
    setSelectedChainId(targetId);
    if (isWalletConnected && walletChainId !== targetId) {
      switchChain({ chainId: targetId });
    }
  };

  const handleSelectMode = (mode: ExecutionMode) => {
    setUserPickedMode(true);
    setExecutionMode(mode);
    if (mode !== "wallet") {
      setWalletConnectAttempted(false);
      resetConnect();
    }
  };

  const handleConnectMetaMask = () => {
    const injectedConnector = connectors[0];
    setUserPickedMode(true);
    setExecutionMode("wallet");
    setWalletConnectAttempted(true);
    if (injectedConnector) {
      connect({ connector: injectedConnector, chainId: selectedChainId });
    }
  };

  const handleSwitchToSelectedChain = () => {
    if (isWalletConnected) {
      switchChain({ chainId: selectedChainId });
    }
  };

  const handleRefreshGlobal = () => {
    setRefreshNonce((n) => n + 1);
  };

  const handleSelectTab = (tabId: TabId) => {
    setActiveTab(tabId);
    setMobileMenuOpen(false);
  };

  const showWalletConnectError =
    hasMounted &&
    executionMode === "wallet" &&
    walletConnectAttempted &&
    Boolean(connectError);

  const tabProps = {
    chainId: selectedChainId,
    executionMode,
    sandboxEnabledForChain,
    sandboxPersona,
    onSelectSandboxPersona: setSandboxPersona,
    connectedAddress: isWalletConnected ? address : undefined,
    walletChainId: hasMounted ? walletChainId : undefined,
    refreshNonce,
    onRefreshGlobal: handleRefreshGlobal,
  };

  const isDark = themeMounted ? theme === "dark" : true;

  return (
    <div className="min-h-screen flex flex-col text-ink relative">
      {/* =================================================================== */}
      {/* CABEÇALHO SUPERIOR FIXO — LOGO, NAVEGAÇÃO PRINCIPAL & TEMA          */}
      {/* =================================================================== */}
      <header
        className="sticky top-0 z-40 border-b border-subtle backdrop-blur-md transition-colors duration-200"
        style={{ backgroundColor: "var(--bg-header)" }}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex h-16 sm:h-[68px] items-center justify-between gap-4">
            {/* Esquerda: Emblema Vault Engineering + Assinatura Tipográfica */}
            <button
              type="button"
              onClick={() => handleSelectTab("transfer")}
              className="flex items-center gap-3 text-left group shrink-0 cursor-pointer"
              aria-label="Vault Engineering — Ir para Transferência Direta"
            >
              <div className="relative h-10 w-10 sm:h-11 sm:w-11 shrink-0 overflow-hidden rounded-lg bg-[#161412] border border-[#D4AF63]/45 shadow-xs transition-transform duration-200 group-hover:border-[#D4AF63]/80">
                <img
                  src="/vaultEngineering_logo.jpg"
                  alt="Logo Vault Engineering"
                  className="absolute pointer-events-none select-none"
                  style={{
                    width: "365%",
                    maxWidth: "none",
                    left: "50%",
                    top: "-24.5%",
                    transform: "translateX(-50%)",
                  }}
                />
              </div>
              <div className="leading-tight">
                <div className="font-serif text-lg sm:text-[21px] font-semibold tracking-tight text-ink">
                  Vault Engineering
                </div>
                <div className="text-[10px] font-medium uppercase tracking-[0.16em] text-gold">
                  Regulated RWA Protocol
                </div>
              </div>
            </button>

            {/* Centro (Desktop): Navegação Principal das 4 Visões */}
            <nav
              aria-label="Navegação principal"
              className="hidden lg:flex items-center h-full gap-1"
            >
              {DAPP_TABS.map((tab) => {
                const isActive = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleSelectTab(tab.id)}
                    aria-current={isActive ? "page" : undefined}
                    className={`relative h-full px-3.5 xl:px-4 inline-flex items-center text-[13px] font-medium transition-colors duration-200 cursor-pointer ${
                      isActive
                        ? "text-ink bg-gold-soft/70"
                        : "text-ink-secondary hover:text-ink hover:bg-gold-soft/35"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-2.5 bottom-0 h-[2px] rounded-full bg-gold"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Direita: Rede + Bloco ao Vivo + Switch Claro/Escuro + Menu Mobile */}
            <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
              {/* Indicador discreto de rede ativa + bloco */}
              <div
                className="hidden sm:inline-flex items-center gap-2 rounded-full border border-subtle bg-surface-solid/80 px-3 py-1.5 text-[11px]"
                title={`Leitura pública via RPC (${activeChainMeta.name})`}
              >
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    isBlockError
                      ? "bg-danger"
                      : blockNumber !== undefined
                        ? "bg-success animate-pulse"
                        : "bg-warning"
                  }`}
                />
                <span className="font-medium text-ink-secondary">
                  {activeChainMeta.shortLabel}
                </span>
                <span className="text-ink-muted" aria-hidden="true">
                  ·
                </span>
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

              {/* Switch de Tema Claro / Escuro (Pill Acessível) */}
              <button
                type="button"
                role="switch"
                aria-checked={isDark}
                aria-label={
                  isDark
                    ? "Alternar para tema claro"
                    : "Alternar para tema escuro"
                }
                title={isDark ? "Modo Claro" : "Modo Escuro"}
                onClick={toggleTheme}
                className="relative inline-flex h-8 w-[60px] items-center rounded-full border border-strong bg-elevated p-1 transition-colors duration-200 hover:border-active cursor-pointer shrink-0"
              >
                <span className="flex w-full items-center justify-between px-1">
                  <SunIcon
                    className={`h-3.5 w-3.5 transition-opacity duration-200 ${
                      isDark ? "text-ink-muted opacity-55" : "text-gold opacity-100"
                    }`}
                  />
                  <MoonIcon
                    className={`h-3.5 w-3.5 transition-opacity duration-200 ${
                      isDark ? "text-gold opacity-100" : "text-ink-muted opacity-55"
                    }`}
                  />
                </span>
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute top-1 left-1 flex h-6 w-6 items-center justify-center rounded-full bg-surface-solid border border-gold-border shadow-xs transition-transform duration-200 ${
                    isDark ? "translate-x-[26px]" : "translate-x-0"
                  }`}
                >
                  {isDark ? (
                    <MoonIcon className="h-3.5 w-3.5 text-gold" />
                  ) : (
                    <SunIcon className="h-3.5 w-3.5 text-gold" />
                  )}
                </span>
              </button>

              {/* Botão Menu Mobile / Tablet */}
              <button
                type="button"
                onClick={() => setMobileMenuOpen((prev) => !prev)}
                aria-expanded={mobileMenuOpen}
                aria-controls="mobile-nav-drawer"
                aria-label="Abrir menu de navegação"
                className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-lg border border-strong bg-surface-solid text-ink hover:border-active cursor-pointer"
              >
                <MenuIcon open={mobileMenuOpen} className="h-4.5 w-4.5" />
              </button>
            </div>
          </div>
        </div>

        {/* Drawer / Menu Suspenso Mobile & Tablet */}
        {mobileMenuOpen && (
          <div
            id="mobile-nav-drawer"
            className="lg:hidden border-t border-subtle bg-surface-solid/95 backdrop-blur-md"
          >
            <nav
              aria-label="Navegação mobile"
              className="mx-auto max-w-7xl px-4 py-3 space-y-1.5"
            >
              {DAPP_TABS.map((tab) => {
                const isActive = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleSelectTab(tab.id)}
                    aria-current={isActive ? "page" : undefined}
                    className={`w-full rounded-xl border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                      isActive
                        ? "border-active bg-gold-soft text-ink"
                        : "border-transparent hover:bg-elevated-soft text-ink-secondary"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-ink">
                        {tab.label}
                      </span>
                      {isActive && (
                        <span className="h-1.5 w-1.5 rounded-full bg-gold" />
                      )}
                    </div>
                    <div className="text-[11px] text-ink-secondary mt-0.5">
                      {tab.subtitle}
                    </div>
                  </button>
                );
              })}

              {/* Status de rede mobile */}
              <div className="pt-2 mt-2 border-t border-subtle flex items-center justify-between text-[11px] text-ink-secondary sm:hidden">
                <span>Rede ativa: {activeChainMeta.name}</span>
                <span className="font-mono font-semibold text-ink">
                  {isBlockLoading
                    ? "…"
                    : isBlockError
                      ? "RPC offline"
                      : blockNumber !== undefined
                        ? `Bloco #${blockNumber.toLocaleString("pt-BR")}`
                        : "—"}
                </span>
              </div>
            </nav>
          </div>
        )}
      </header>

      {/* =================================================================== */}
      {/* SUB-BARRA INSTITUCIONAL — MODO DE EXECUÇÃO, PERSONA, REDE & WALLET  */}
      {/* =================================================================== */}
      <div
        className="border-b border-subtle backdrop-blur-sm"
        style={{ backgroundColor: "var(--bg-subbar)" }}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 py-2.5 flex flex-col gap-2.5 xl:flex-row xl:items-center xl:justify-between">
          {/* Esquerda: Modo de Execução + Persona Sandbox */}
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-muted">
              Execução
            </span>
            <div className="inline-flex flex-wrap items-center rounded-lg border border-subtle bg-surface-solid/85 p-0.5 gap-0.5">
              {sandboxEnabledForChain && (
                <button
                  type="button"
                  onClick={() => handleSelectMode("sandbox")}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all duration-150 cursor-pointer ${
                    executionMode === "sandbox"
                      ? "vault-btn-gold shadow-xs"
                      : "text-ink-secondary hover:text-ink"
                  }`}
                >
                  Modo Sandbox
                </button>
              )}
              <button
                type="button"
                onClick={() => handleSelectMode("wallet")}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all duration-150 cursor-pointer ${
                  executionMode === "wallet"
                    ? "vault-btn-primary shadow-xs"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                Carteira Própria
              </button>
              <button
                type="button"
                onClick={() => handleSelectMode("readonly")}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-all duration-150 cursor-pointer ${
                  executionMode === "readonly"
                    ? "bg-elevated text-ink border border-strong"
                    : "text-ink-secondary hover:text-ink"
                }`}
              >
                Somente Leitura
              </button>
            </div>

            {/* Seletor de Persona quando em Modo Sandbox */}
            {hasMounted &&
              executionMode === "sandbox" &&
              sandboxEnabledForChain && (
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="sandbox-persona-select"
                    className="text-[10px] font-semibold uppercase tracking-[0.14em] text-gold shrink-0"
                  >
                    Persona
                  </label>
                  <select
                    id="sandbox-persona-select"
                    value={sandboxPersona}
                    onChange={(e) =>
                      setSandboxPersona(e.target.value as SandboxPersonaId)
                    }
                    className="vault-select rounded-lg px-2.5 py-1 text-xs font-semibold max-w-[230px] sm:max-w-none"
                  >
                    {personasForChain.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} ({shortenAddress(p.address)})
                      </option>
                    ))}
                  </select>
                </div>
              )}
          </div>

          {/* Direita: Seletor de Rede + Status Deploy + Carteira MetaMask */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold border ${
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

            {/* Seletor de Rede */}
            <div className="inline-flex items-center rounded-lg border border-subtle bg-surface-solid/85 p-0.5">
              {SUPPORTED_CHAINS.map((chain) => {
                const id = chain.id as SupportedChainId;
                const meta = CHAIN_METADATA[id];
                const isSelected = selectedChainId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleSelectChain(id)}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                      isSelected
                        ? "bg-gold-soft text-gold border border-gold-border"
                        : "text-ink-secondary hover:text-ink"
                    }`}
                  >
                    {meta.shortLabel}
                  </button>
                );
              })}
            </div>

            {isWrongWalletChain && (
              <button
                type="button"
                onClick={handleSwitchToSelectedChain}
                disabled={isSwitching}
                className="vault-btn-warning rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {isSwitching ? "Trocando…" : `Trocar p/ ${activeChainMeta.name}`}
              </button>
            )}

            {isWalletConnected && address ? (
              <div className="inline-flex items-center gap-2 rounded-lg border border-success-border bg-success-soft px-2.5 py-1 text-xs">
                <span className="font-mono font-semibold text-success-text">
                  {shortenAddress(address)}
                </span>
                <button
                  type="button"
                  onClick={() => disconnect()}
                  className="text-success-text hover:underline font-semibold cursor-pointer"
                >
                  Sair
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={handleConnectMetaMask}
                disabled={!hasMounted || isConnecting}
                className="vault-btn-primary rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-60 cursor-pointer"
              >
                {hasMounted && isConnecting
                  ? "Conectando…"
                  : "Conectar MetaMask"}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* =================================================================== */}
      {/* CONTEÚDO PRINCIPAL                                                  */}
      {/* =================================================================== */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 py-7 sm:py-9 space-y-7">
        {/* Cabeçalho Editorial do Módulo Ativo */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 pb-5 border-b border-subtle">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-medium uppercase tracking-[0.14em] text-gold">
              <span>EURt · USDt · GBPt</span>
              <span className="text-ink-muted" aria-hidden="true">
                /
              </span>
              <span className="text-ink-secondary">
                {activeChainMeta.name}
              </span>
            </div>
            <h1 className="font-serif text-2xl sm:text-3xl font-semibold tracking-tight text-ink">
              {activeTabMeta.label}
            </h1>
            <p className="text-xs sm:text-sm text-ink-secondary max-w-2xl">
              {activeTabMeta.subtitle}
            </p>
          </div>

          <div className="inline-flex items-center gap-2 self-start sm:self-end rounded-full border border-subtle bg-surface px-3.5 py-1.5 text-[11px] text-ink-secondary backdrop-blur-md">
            <span className="h-1.5 w-1.5 rounded-full bg-gold shrink-0" />
            <span>
              {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain
                ? "Sandbox ativo · assinaturas em testnet via servidor"
                : executionMode === "wallet"
                  ? "Carteira própria · assinatura direta via MetaMask"
                  : "Leitura pública on-chain · Zero PII"}
            </span>
          </div>
        </section>

        {/* Aviso de erro de carteira: exibido SOMENTE se o usuário escolher Carteira Própria e clicar para conectar */}
        {showWalletConnectError && connectError && (
          <div className="rounded-2xl border border-warning-border bg-warning-soft px-4 py-3 text-xs text-warning-text flex flex-wrap items-center justify-between gap-2 backdrop-blur-md">
            <div>
              <strong className="font-semibold">Conexão de carteira:</strong>{" "}
              {connectError.message}. Você pode continuar normalmente no Modo
              Sandbox ou Somente Leitura.
            </div>
            <button
              type="button"
              onClick={() => {
                setWalletConnectAttempted(false);
                resetConnect();
              }}
              className="text-[11px] font-semibold underline hover:opacity-80 cursor-pointer"
            >
              Dispensar
            </button>
          </div>
        )}

        {/* Módulo Ativo */}
        <div>
          {activeTab === "transfer" && <DirectTransferTab {...tabProps} />}
          {activeTab === "market" && <SecondaryMarketTab {...tabProps} />}
          {activeTab === "simulator" && (
            <ComplianceSimulatorTab {...tabProps} />
          )}
          {activeTab === "audit" && <AuditAndProofsTab {...tabProps} />}
        </div>
      </main>

      {/* =================================================================== */}
      {/* RODAPÉ INSTITUCIONAL DISCRETO                                       */}
      {/* =================================================================== */}
      <footer className="border-t border-subtle bg-surface/90 backdrop-blur-md py-6 mt-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs text-ink-secondary">
          <div className="space-y-1">
            <div className="font-serif text-sm font-semibold text-ink">
              Vault Engineering · Regulated RWA Protocol
            </div>
            <p className="text-[11px] text-ink-secondary leading-relaxed">
              Protótipo acadêmico em rede de testes ({activeChainMeta.name}) com
              ativos fictícios (EURt, USDt, GBPt). Controles técnicos on-chain
              não equivalem a certificação ou autorização regulatória.
            </p>
          </div>
          <span className="font-mono text-[11px] text-ink-muted shrink-0">
            Zero PII On-Chain ·{" "}
            {demoWallets ? "9 Carteiras Sintéticas" : "Sem Deploy"} ·{" "}
            {contracts.eurt ? shortenAddress(contracts.eurt) : "—"}
          </span>
        </div>
      </footer>
    </div>
  );
}
