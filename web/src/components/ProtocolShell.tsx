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
    subtitle: "Pré-voo multi-falha em tempo real & Teste de Burla on-chain",
  },
  {
    id: "market",
    label: "Mercado Secundário",
    subtitle: "Corredor Ganha-Ganha, livro de ofertas & liquidação atômica DvP",
  },
  {
    id: "simulator",
    label: "Simulador de Compliance",
    subtitle: "Identidades técnicas W1..W9 (Zero PII) & governança emergencial",
  },
  {
    id: "audit",
    label: "Auditoria, Provas & Lastro",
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
  const [settingsOpen, setSettingsOpen] = useState(false);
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

  // Padrão obrigatório: inicializa em Modo Sandbox sempre que enabled: true na rede ativa;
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
    setSettingsOpen((prev) => !prev);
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
    <div className="min-h-screen flex flex-col text-ink relative">
      {/* =================================================================== */}
      {/* CABEÇALHO SUPERIOR FIXO — LOGO · 4 ABAS · TEMA + CONFIGURAÇÕES      */}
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
              <div className="relative h-10 w-10 sm:h-11 sm:w-11 shrink-0 overflow-hidden rounded-lg bg-[#161412] border border-[#D4AF63]/45 shadow-xs transition-colors duration-200 group-hover:border-[#D4AF63]/80">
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

            {/* Direita: Switch de Tema Claro/Escuro (simétrico) + Gatilho Configurações + Menu Mobile */}
            <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
              {/* Switch de Tema Claro / Escuro — geometria determinística 60×32px (interno 58×30px, pino 24×24px, folga exata 3px em todos os lados) */}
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
                className="relative inline-flex h-8 w-[60px] shrink-0 items-center rounded-full border border-strong bg-elevated transition-colors duration-200 hover:border-active cursor-pointer"
              >
                {/* Ícones de trilha centralizados exatamente em (15px, 15px) e (43px, 15px) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[3px] top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center opacity-0 dark:opacity-55 transition-opacity duration-200"
                >
                  <SunIcon className="h-3.5 w-3.5 text-ink-muted" />
                </span>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute right-[3px] top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center opacity-55 dark:opacity-0 transition-opacity duration-200"
                >
                  <MoonIcon className="h-3.5 w-3.5 text-ink-muted" />
                </span>

                {/* Pino móvel 24×24px centralizado verticalmente e deslocado 0px ↔ 28px via classe .dark (0 layout shift na hidratação) */}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-[3px] top-1/2 -translate-y-1/2 flex h-6 w-6 items-center justify-center rounded-full bg-surface-solid border border-gold-border shadow-xs translate-x-0 dark:translate-x-[28px] transition-transform duration-200 ease-out"
                >
                  <SunIcon className="h-3.5 w-3.5 text-gold block dark:hidden" />
                  <MoonIcon className="h-3.5 w-3.5 text-gold hidden dark:block" />
                </span>
              </button>

              {/* Gatilho Compacto do Painel Lateral de Configurações */}
              <button
                type="button"
                onClick={handleToggleSettings}
                aria-expanded={settingsOpen}
                aria-controls="execution-settings-drawer"
                aria-label="Abrir configurações de execução"
                title="Configurações de Execução, Persona, Rede e MetaMask"
                className={`inline-flex h-9 items-center gap-2 rounded-lg border px-2.5 sm:px-3 text-xs font-semibold transition-all duration-150 cursor-pointer ${
                  settingsOpen
                    ? "border-active bg-gold-soft text-ink"
                    : "border-strong bg-surface-solid/90 text-ink hover:border-active"
                }`}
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
                <span className="hidden sm:inline font-mono text-[11px] tracking-tight">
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
            </nav>
          </div>
        )}
      </header>

      {/* =================================================================== */}
      {/* MENU LATERAL DIREITO FLUTUANTE / RETRÁTIL DE CONFIGURAÇÕES          */}
      {/* =================================================================== */}
      <ExecutionDrawer
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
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
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 py-7 sm:py-8 space-y-6">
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

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-2 self-start sm:self-end rounded-full border border-subtle bg-surface px-3.5 py-1.5 text-[11px] text-ink-secondary hover:border-active hover:text-ink transition-colors backdrop-blur-md cursor-pointer"
            title="Clique para ajustar modo de execução, persona ou rede"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-gold shrink-0" />
            <span>
              {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain
                ? `Sandbox ativo (${sandboxPersona}) · assinaturas em testnet`
                : executionMode === "wallet"
                  ? "Carteira própria · assinatura direta via MetaMask"
                  : "Leitura pública on-chain · Zero PII"}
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
