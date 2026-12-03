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
import {
  ExecutionDrawer,
  SlidersIcon,
  formatExecutionSummary,
} from "./ExecutionDrawer";
import { useAdvancedData } from "./PreferencesProvider";
import { useTheme } from "./ThemeProvider";
import { AuditAndProofsTab } from "./tabs/AuditAndProofsTab";
import { ComplianceSimulatorTab } from "./tabs/ComplianceSimulatorTab";
import { DirectTransferTab } from "./tabs/DirectTransferTab";
import { SecondaryMarketTab } from "./tabs/SecondaryMarketTab";

type TabId = "transfer" | "market" | "simulator" | "audit";

const DAPP_TABS: readonly {
  id: TabId;
  label: string;
  subtitle: string;
}[] = [
  {
    id: "transfer",
    label: "Transferência Direta",
    subtitle: "Validação de compliance em tempo real e simulação de bloqueio na rede",
  },
  {
    id: "market",
    label: "Mercado Secundário",
    subtitle: "Corredor Ganha-Ganha, livro de ofertas e liquidação atômica DvP",
  },
  {
    id: "simulator",
    label: "Simulador de Compliance",
    subtitle: "Carteiras sintéticas W1..W9 (Zero PII) e governança emergencial",
  },
  {
    id: "audit",
    label: "Auditoria, Provas & Lastro",
    subtitle: "Prova de reservas, evidências verificáveis e trilha de eventos",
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
  const { advancedData } = useAdvancedData();
  const [selectedChainId, setSelectedChainId] = useState<SupportedChainId>(
    () => getDefaultChainId(),
  );
  const [activeTab, setActiveTab] = useState<TabId>("transfer");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPinned, setSettingsPinned] = useState(false);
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

  // Inicializa em Modo Sandbox sempre que enabled: true na rede ativa;
  // cai em Somente Leitura apenas se o Sandbox estiver desligado no servidor.
  useEffect(() => {
    if (!hasMounted || userPickedMode) return;
    if (sandboxEnabledForChain) {
      setExecutionMode("sandbox");
    } else if (sandboxStatusQuery.isFetched) {
      setExecutionMode("readonly");
    }
  }, [
    hasMounted,
    userPickedMode,
    sandboxEnabledForChain,
    sandboxStatusQuery.isFetched,
  ]);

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

  const handleToggleSettings = () => {
    setMobileMenuOpen(false);
    setSettingsOpen((prev) => {
      if (prev) setSettingsPinned(false);
      return !prev;
    });
  };

  const handleToggleMobileMenu = () => {
    setSettingsOpen(false);
    setMobileMenuOpen((prev) => !prev);
  };

  const walletConnectErrorMessage =
    hasMounted &&
    executionMode === "wallet" &&
    walletConnectAttempted &&
    connectError
      ? connectError.message
      : null;

  const compactSummary = formatExecutionSummary({
    hasMounted,
    executionMode,
    sandboxEnabledForChain,
    sandboxPersona,
    selectedChainId,
  });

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
    <div
      className={`min-h-screen flex flex-col text-ink relative transition-[padding-right] duration-250 ease-out ${
        settingsOpen ? "lg:pr-80" : "lg:pr-0"
      }`}
    >
      {/* =================================================================== */}
      {/* CABEÇALHO SUPERIOR FIXO — LOGO · 4 ABAS · TEMA + CONFIGURAÇÕES      */}
      {/* =================================================================== */}
      <header
        className="sticky top-0 z-40 border-b border-subtle backdrop-blur-md transition-colors duration-200"
        style={{ backgroundColor: "var(--bg-header)" }}
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="flex h-[72px] sm:h-[76px] items-center justify-between gap-4">
            {/* Esquerda: Emblema Vault Engineering + Assinatura Tipográfica */}
            <button
              type="button"
              onClick={() => handleSelectTab("transfer")}
              className="flex items-center gap-3 text-left group shrink-0 cursor-pointer"
              aria-label="Vault Engineering — Ir para Transferência Direta"
            >
              <div className="relative h-11 w-11 sm:h-12 sm:w-12 shrink-0 overflow-hidden rounded-lg bg-[#161412] border border-[#D4AF63]/45 shadow-xs transition-colors duration-200 group-hover:border-[#D4AF63]/80">
                <img
                  src="/vaultEngineering_logo.png"
                  alt="Logo Vault Engineering"
                  className="h-full w-full object-cover pointer-events-none select-none"
                />
              </div>
              <div className="leading-tight">
                <div className="font-serif text-xl sm:text-[23px] font-semibold tracking-tight text-ink">
                  Vault Engineering
                </div>
                <div className="text-xs font-medium uppercase tracking-[0.14em] text-gold">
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
                    className={`relative h-full px-3.5 xl:px-4.5 inline-flex items-center text-sm font-medium transition-colors duration-200 cursor-pointer whitespace-nowrap ${
                      isActive
                        ? "text-ink bg-gold-soft/70"
                        : "text-ink-secondary hover:text-ink hover:bg-gold-soft/35"
                    }`}
                  >
                    <span>{tab.label}</span>
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-3 bottom-0 h-[2.5px] rounded-full bg-gold"
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {/* Direita: Switch de Tema Claro/Escuro (100% simétrico) + Gatilho Configurações + Menu Mobile */}
            <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
              {/* Switch de Tema Claro / Escuro — posicionamento absoluto 100% simétrico (3px à esquerda no Claro, 3px à direita no Escuro) */}
              <button
                type="button"
                role="switch"
                aria-checked={isDark}
                aria-label={
                  isDark
                    ? "Alternar para tema claro"
                    : "Alternar para tema escuro"
                }
                title={isDark ? "Mudar para Modo Claro" : "Mudar para Modo Escuro"}
                onClick={toggleTheme}
                className="relative box-border inline-flex h-9 w-[68px] shrink-0 items-center rounded-full border border-strong bg-elevated transition-colors duration-200 hover:border-active cursor-pointer"
              >
                {/* Ícones de trilha exatamente centralizados sobre as posições finais do pino (3px da borda esquerda e 3px da borda direita) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[3px] top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center opacity-0 dark:opacity-60 transition-opacity duration-200"
                >
                  <SunIcon className="h-4 w-4 text-ink-muted" />
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-[3px] top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center opacity-60 dark:opacity-0 transition-opacity duration-200"
                >
                  <MoonIcon className="h-4 w-4 text-ink-muted" />
                </span>

                {/* Pino móvel 28×28px (1.75rem) com margem determinística de 3px em ambos os lados (zero translate-x) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 -translate-y-1/2 left-[3px] dark:left-[calc(100%-3px-1.75rem)] flex h-7 w-7 items-center justify-center rounded-full bg-surface-solid border border-gold-border shadow-xs transition-[left] duration-200 ease-out"
                >
                  <SunIcon className="h-4 w-4 text-gold block dark:hidden" />
                  <MoonIcon className="h-4 w-4 text-gold hidden dark:block" />
                </span>
              </button>

              {/* Gatilho Compacto do Painel Lateral de Configurações */}
              <button
                type="button"
                onClick={handleToggleSettings}
                aria-expanded={settingsOpen}
                aria-controls="execution-settings-drawer"
                aria-label="Abrir configurações de execução"
                title="Configurações de Execução, Persona, Rede e Dados Avançados"
                className={`inline-flex h-10 items-center gap-2 rounded-xl border px-3 sm:px-3.5 text-xs sm:text-sm font-semibold transition-all duration-150 cursor-pointer ${
                  settingsOpen
                    ? "border-active bg-gold-soft text-ink"
                    : "border-strong bg-surface-solid/90 text-ink hover:border-active"
                }`}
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
                <span className="hidden sm:inline font-mono text-xs tracking-tight">
                  {compactSummary}
                </span>
              </button>

              {/* Botão Menu Mobile / Tablet */}
              <button
                type="button"
                onClick={handleToggleMobileMenu}
                aria-expanded={mobileMenuOpen}
                aria-controls="mobile-nav-drawer"
                aria-label="Abrir menu de navegação"
                className="lg:hidden inline-flex h-10 w-10 items-center justify-center rounded-xl border border-strong bg-surface-solid text-ink hover:border-active cursor-pointer"
              >
                <MenuIcon open={mobileMenuOpen} className="h-5 w-5" />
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
              className="mx-auto max-w-7xl px-4 py-3.5 space-y-2"
            >
              {DAPP_TABS.map((tab) => {
                const isActive = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleSelectTab(tab.id)}
                    aria-current={isActive ? "page" : undefined}
                    className={`w-full rounded-xl border px-4 py-3 text-left transition-colors cursor-pointer ${
                      isActive
                        ? "border-active bg-gold-soft text-ink"
                        : "border-transparent hover:bg-elevated-soft text-ink-secondary"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-base font-semibold text-ink">
                        {tab.label}
                      </span>
                      {isActive && (
                        <span className="h-2 w-2 rounded-full bg-gold" />
                      )}
                    </div>
                    <div className="text-xs text-ink-secondary mt-0.5">
                      {tab.subtitle}
                    </div>
                  </button>
                );
              })}
            </nav>
          </div>
        )}
      </header>

      {/* =================================================================== */}
      {/* MENU LATERAL DIREITO (PUSH EM DESKTOP + ABERTURA POR PROXIMIDADE)   */}
      {/* =================================================================== */}
      <ExecutionDrawer
        open={settingsOpen}
        onOpenChange={(next) => {
          setSettingsOpen(next);
          if (!next) setSettingsPinned(false);
        }}
        pinned={settingsPinned}
        onTogglePin={() => setSettingsPinned((p) => !p)}
        hasMounted={hasMounted}
        selectedChainId={selectedChainId}
        onSelectChain={handleSelectChain}
        isDeployed={isDeployed}
        blockNumber={blockNumber}
        isBlockLoading={isBlockLoading}
        isBlockError={isBlockError}
        executionMode={executionMode}
        onSelectMode={handleSelectMode}
        sandboxEnabledForChain={sandboxEnabledForChain}
        sandboxPersona={sandboxPersona}
        onSelectSandboxPersona={setSandboxPersona}
        personasForChain={personasForChain}
        isWalletConnected={isWalletConnected}
        connectedAddress={isWalletConnected ? address : undefined}
        isWrongWalletChain={isWrongWalletChain}
        isConnecting={isConnecting}
        isSwitching={isSwitching}
        onConnectMetaMask={handleConnectMetaMask}
        onDisconnect={() => disconnect()}
        onSwitchChain={handleSwitchToSelectedChain}
        walletConnectErrorMessage={walletConnectErrorMessage}
        onDismissWalletError={() => {
          setWalletConnectAttempted(false);
          resetConnect();
        }}
      />

      {/* =================================================================== */}
      {/* CONTEÚDO PRINCIPAL                                                  */}
      {/* =================================================================== */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 py-7 sm:py-9 space-y-7">
        {/* Cabeçalho Editorial do Módulo Ativo */}
        <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-subtle">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-gold">
              <span>EURt · USDt · GBPt</span>
              <span className="text-ink-muted" aria-hidden="true">
                /
              </span>
              <span className="text-ink-secondary">
                {activeChainMeta.name}
              </span>
            </div>
            <h1 className="font-serif text-3xl sm:text-4xl font-semibold tracking-tight text-ink">
              {activeTabMeta.label}
            </h1>
            <p className="text-sm sm:text-base text-ink-secondary max-w-2xl">
              {activeTabMeta.subtitle}
            </p>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-2 self-start sm:self-end rounded-full border border-subtle bg-surface px-4 py-2 text-xs sm:text-sm font-medium text-ink-secondary hover:border-active hover:text-ink transition-colors backdrop-blur-md cursor-pointer"
            title="Clique para ajustar modo de execução, persona, rede ou dados avançados"
          >
            <span className="h-2 w-2 rounded-full bg-gold shrink-0" />
            <span>
              {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain
                ? `Sandbox ativo (${sandboxPersona}) · demonstração em testnet`
                : executionMode === "wallet"
                  ? "Carteira própria · assinatura direta via MetaMask"
                  : "Leitura pública · Zero PII"}
            </span>
          </button>
        </section>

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
      <footer className="border-t border-subtle bg-surface/90 backdrop-blur-md py-7 mt-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-sm text-ink-secondary">
          <div className="space-y-1">
            <div className="font-serif text-base font-semibold text-ink">
              Vault Engineering · Regulated RWA Protocol
            </div>
            <p className="text-xs sm:text-sm text-ink-secondary leading-relaxed">
              Protótipo acadêmico em rede de testes ({activeChainMeta.name}) com
              ativos fictícios (EURt, USDt, GBPt). Controles técnicos on-chain
              não equivalem a certificação ou autorização regulatória.
            </p>
          </div>
          <span className="font-mono text-xs text-ink-muted shrink-0">
            Zero PII On-Chain ·{" "}
            {demoWallets ? "9 Carteiras Sintéticas" : "Sem Deploy"}
            {advancedData && contracts.eurt
              ? ` · ${shortenAddress(contracts.eurt)}`
              : ""}
          </span>
        </div>
      </footer>
    </div>
  );
}
