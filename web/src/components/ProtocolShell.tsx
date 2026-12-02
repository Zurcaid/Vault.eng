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
import { AuditAndProofsTab } from "./tabs/AuditAndProofsTab";
import { ComplianceSimulatorTab } from "./tabs/ComplianceSimulatorTab";
import { DirectTransferTab } from "./tabs/DirectTransferTab";
import { SecondaryMarketTab } from "./tabs/SecondaryMarketTab";

type TabId = "transfer" | "market" | "simulator" | "audit";

const DAPP_TABS: readonly { id: TabId; label: string; subtitle: string }[] = [
  {
    id: "transfer",
    label: "Transferência Direta",
    subtitle: "Pré-voo multi-falha & Teste de Burla",
  },
  {
    id: "market",
    label: "Mercado Secundário",
    subtitle: "Corredor Ganha-Ganha & DvP Atômico",
  },
  {
    id: "simulator",
    label: "Simulador de Compliance",
    subtitle: "Carteiras W1..W9 (Zero PII)",
  },
  {
    id: "audit",
    label: "Auditoria, Provas & Lastro",
    subtitle: "Provas On-Chain & Feed Paginado",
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

export function ProtocolShell() {
  const hasMounted = useHasMounted();
  const [selectedChainId, setSelectedChainId] = useState<SupportedChainId>(
    () => getDefaultChainId(),
  );
  const [activeTab, setActiveTab] = useState<TabId>("transfer");
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("readonly");
  const [userPickedMode, setUserPickedMode] = useState(false);
  const [sandboxPersona, setSandboxPersona] = useState<SandboxPersonaId>("W1");
  const [refreshNonce, setRefreshNonce] = useState(0);

  const { address, chainId: walletChainId, isConnected } = useAccount();
  const {
    connectors,
    connect,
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

  const handleSelectChain = (targetId: SupportedChainId) => {
    setSelectedChainId(targetId);
    if (isWalletConnected && walletChainId !== targetId) {
      switchChain({ chainId: targetId });
    }
  };

  const handleSelectMode = (mode: ExecutionMode) => {
    setUserPickedMode(true);
    setExecutionMode(mode);
  };

  const handleConnectMetaMask = () => {
    const injectedConnector = connectors[0];
    if (injectedConnector) {
      setUserPickedMode(true);
      setExecutionMode("wallet");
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

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Cabeçalho Institucional */}
      <header className="border-b border-slate-200 bg-white/95 backdrop-blur sticky top-0 z-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-3.5 space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-start sm:items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-slate-900 text-white flex items-center justify-center font-bold tracking-tight text-sm shrink-0">
                RWA
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-base sm:text-lg font-semibold text-slate-900 tracking-tight">
                    Vault.eng · Protocolo de Ativos Tokenizados Regulados
                  </h1>
                  <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
                    {isDeployed ? "On-Chain Ativo" : "Aguardando Deploy"}
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  <span className="font-medium text-slate-700">
                    EURt · USDt · GBPt
                  </span>{" "}
                  · Compliance Explicável On-Chain &amp; Mercado Secundário Fechado (DvP)
                </p>
              </div>
            </div>

            {/* Bloco Ao Vivo + Rede + MetaMask */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs"
                title={`Leitura pública via RPC (${activeChainMeta.name})`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    isBlockError
                      ? "bg-rose-500"
                      : blockNumber !== undefined
                        ? "bg-emerald-500 animate-pulse"
                        : "bg-amber-400"
                  }`}
                />
                <span className="text-slate-500 font-medium">Bloco</span>
                <span className="font-mono font-semibold text-slate-900">
                  {isBlockLoading
                    ? "…"
                    : isBlockError
                      ? "RPC offline"
                      : blockNumber !== undefined
                        ? `#${blockNumber.toLocaleString("pt-BR")}`
                        : "—"}
                </span>
              </div>

              {/* Seletor de Rede */}
              <div className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-0.5">
                {SUPPORTED_CHAINS.map((chain) => {
                  const id = chain.id as SupportedChainId;
                  const meta = CHAIN_METADATA[id];
                  const isSelected = selectedChainId === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => handleSelectChain(id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        isSelected
                          ? "bg-slate-900 text-white"
                          : "text-slate-600 hover:text-slate-900 hover:bg-slate-100"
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
                  className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-60 cursor-pointer"
                >
                  {isSwitching ? "Trocando…" : `Trocar p/ ${activeChainMeta.name}`}
                </button>
              )}

              {isWalletConnected && address ? (
                <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs">
                  <span className="font-mono font-medium text-emerald-900">
                    {shortenAddress(address)}
                  </span>
                  <button
                    type="button"
                    onClick={() => disconnect()}
                    className="text-emerald-700 hover:text-emerald-950 font-semibold underline cursor-pointer"
                  >
                    Sair
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleConnectMetaMask}
                  disabled={!hasMounted || isConnecting}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60 cursor-pointer"
                >
                  {hasMounted && isConnecting
                    ? "Conectando…"
                    : "Conectar MetaMask"}
                </button>
              )}
            </div>
          </div>

          {/* Barra de Modo de Execução + Seletor de Persona Sandbox */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pt-2.5 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Modo de Execução:
              </span>
              <div className="inline-flex flex-wrap items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 gap-0.5">
                {sandboxEnabledForChain && (
                  <button
                    type="button"
                    onClick={() => handleSelectMode("sandbox")}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                      executionMode === "sandbox"
                        ? "bg-indigo-600 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Modo Sandbox (Demo Instantânea)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleSelectMode("wallet")}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    executionMode === "wallet"
                      ? "bg-slate-900 text-white shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Carteira Própria (MetaMask)
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectMode("readonly")}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                    executionMode === "readonly"
                      ? "bg-slate-700 text-white shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Somente Leitura
                </button>
              </div>
            </div>

            {/* Seletor de Persona quando em Modo Sandbox */}
            {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain && (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="sandbox-persona-select"
                  className="text-[11px] font-semibold uppercase tracking-wide text-indigo-700 shrink-0"
                >
                  Persona Ativa:
                </label>
                <select
                  id="sandbox-persona-select"
                  value={sandboxPersona}
                  onChange={(e) =>
                    setSandboxPersona(e.target.value as SandboxPersonaId)
                  }
                  className="rounded-lg border border-indigo-300 bg-indigo-50/70 px-2.5 py-1 text-xs font-semibold text-indigo-950 focus:border-indigo-500 focus:outline-none"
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
        </div>
      </header>

      {/* Banner Discreto de Ambiente de Demonstração & Transparência Regulatória */}
      <div className="border-b border-slate-200/80 bg-slate-900 text-slate-200">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded bg-indigo-500/20 px-1.5 py-0.5 font-semibold text-indigo-200 border border-indigo-400/30">
              Ambiente de Demonstração ({activeChainMeta.name})
            </span>
            <span>
              {hasMounted && executionMode === "sandbox" && sandboxEnabledForChain
                ? "Modo Sandbox ao vivo ativo: assinaturas executadas com segurança no servidor em rede de testes (sem precisar de MetaMask)."
                : "Ativos fictícios EURt/USDt/GBPt com apelidos sintéticos off-chain W1..W9 (Zero PII on-chain)."}
            </span>
          </div>
          <span className="text-slate-400">
            Protótipo em rede de testes · Não equivale a certificação regulatória
          </span>
        </div>
      </div>

      {/* Conteúdo Principal */}
      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-6 space-y-6">
        {hasMounted && connectError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <strong className="font-semibold">Conexão de carteira:</strong>{" "}
            {connectError.message}. Você pode continuar normalmente no Modo Sandbox ou Somente Leitura.
          </div>
        )}

        {/* Navegação das 4 Abas Reais */}
        <nav
          aria-label="Módulos do dApp"
          className="grid grid-cols-2 lg:grid-cols-4 gap-2.5"
        >
          {DAPP_TABS.map((tab) => {
            const isActive = tab.id === activeTab;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-2xl border px-4 py-3 text-left transition-all cursor-pointer ${
                  isActive
                    ? "border-indigo-600 bg-white shadow-sm ring-1 ring-indigo-600"
                    : "border-slate-200 bg-white/70 hover:bg-white hover:border-slate-300"
                }`}
              >
                <div
                  className={`text-xs sm:text-sm font-semibold ${
                    isActive ? "text-indigo-700" : "text-slate-900"
                  }`}
                >
                  {tab.label}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                  {tab.subtitle}
                </div>
              </button>
            );
          })}
        </nav>

        {/* Módulo Ativo */}
        <div>
          {activeTab === "transfer" && <DirectTransferTab {...tabProps} />}
          {activeTab === "market" && <SecondaryMarketTab {...tabProps} />}
          {activeTab === "simulator" && <ComplianceSimulatorTab {...tabProps} />}
          {activeTab === "audit" && <AuditAndProofsTab {...tabProps} />}
        </div>
      </main>

      {/* Rodapé Institucional */}
      <footer className="border-t border-slate-200 bg-white py-5 mt-8">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500">
          <p>
            Protótipo acadêmico em rede de testes ({activeChainMeta.name}) com ativos fictícios (EURt, USDt, GBPt). Controles técnicos on-chain não equivalem a certificação ou autorização regulatória.
          </p>
          <span className="font-mono text-slate-400 shrink-0">
            Zero PII On-Chain · {demoWallets ? "9 Carteiras Sintéticas" : "Sem Deploy"} ·{" "}
            {contracts.eurt ? shortenAddress(contracts.eurt) : "—"}
          </span>
        </div>
      </footer>
    </div>
  );
}
