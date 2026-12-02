"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import {
  useAccount,
  useBlockNumber,
  useConnect,
  useDisconnect,
  useSwitchChain,
} from "wagmi";
import {
  ComplianceErrorCode,
  ComplianceFailureBit,
  TOKEN_SCALE,
  evaluateProposalEconomics,
  formatBpsPercentPtBr,
  formatTokenAmountPtBr,
  translateDiagnosis,
} from "@rwa/shared";
import { CONTRACT_ABIS } from "@/abi";
import {
  CHAIN_METADATA,
  SUPPORTED_CHAINS,
  getDefaultChainId,
  type SupportedChainId,
} from "@/config/chains";
import {
  getContractsForChain,
  getExplorerAddressUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";

type TabId = "transfer" | "market" | "simulator" | "audit";

interface PlannedTab {
  id: TabId;
  label: string;
  phaseBadge: string;
  summary: string;
  deliverables: readonly string[];
}

const PLANNED_TABS: readonly PlannedTab[] = [
  {
    id: "transfer",
    label: "Transferência Direta",
    phaseBadge: "Fases 3 & 7",
    summary:
      "Pré-validação em tempo real via ComplianceEngine.simulateTransfer() com tradução multi-falha em português e Botão de Tentativa Direta (Teste de Burla).",
    deliverables: [
      "Leitura de saldos regulados (EURt, USDt, GBPt — 6 casas decimais)",
      "Banner de diagnóstico acionável com ajuste rápido para maxAllowedAmount",
      "Envio direto ao contrato (gas explícito) provando revert on-chain no Basescan",
    ],
  },
  {
    id: "market",
    label: "Mercado Secundário",
    phaseBadge: "Fases 4 & 7",
    summary:
      "Livro de ofertas fechado com escrow, liquidação atômica DvP (EURt / USDt), revalidação bilateral de compliance no aceite e Alerta de Proteção ao Vendedor.",
    deliverables: [
      "Criação e cancelamento de ofertas com bloqueio em escrow",
      "Envio de propostas com memória de cálculo aberta (penalidade, piso, teto e spread)",
      "Aceite atômico protegido por ReentrancyGuard e histórico via eventos on-chain",
    ],
  },
  {
    id: "simulator",
    label: "Simulador de Compliance",
    phaseBadge: "Fases 3, 5 & 7",
    summary:
      "Painel demonstrativo para alternar estados das carteiras sintéticas W1..W9 (aprovada, revogada, KYC expirado, carência, jurisdição 999 e concentração).",
    deliverables: [
      "Inspeção técnica de IdentityRecord (Zero PII / LGPD)",
      "Testes de fronteira exata (lockupUntil - 1 vs lockupUntil; limite + 0,000001 EURt)",
      "Preparado para modo Sandbox ao vivo via rota de servidor nas fases seguintes",
    ],
  },
  {
    id: "audit",
    label: "Auditoria & Lastro",
    phaseBadge: "Fases 6–8",
    summary:
      "Trilha auditável de tentativas bloqueadas (TransferAttemptBlocked), versionamento do motor de regras (engineVersion) e gancho opcional de Prova de Lastro.",
    deliverables: [
      "Histórico indexável via eth_getLogs com links diretos para Basescan / Etherscan",
      "Registro de upgrades ERC-165 do ComplianceEngine e alterações de governança",
      "Monitoramento de IReserveAttestation e pausa emergencial de emissões",
    ],
  },
];

function shortenAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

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

  const { address, chainId: walletChainId, isConnected } = useAccount();
  const { connectors, connect, isPending: isConnecting, error: connectError } =
    useConnect();
  const { disconnect } = useDisconnect();
  const { switchChain, isPending: isSwitching } = useSwitchChain();

  // Leitura ao vivo do bloco atual via viem/wagmi sem precisar conectar carteira
  // (refetchInterval único de 12s sem watch: true, evitando polling duplicado e HTTP 429 em RPC público)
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
  const isDeployed = isCoreProtocolDeployed(selectedChainId);
  const isWrongWalletChain =
    isWalletConnected && walletChainId !== selectedChainId;

  // Smoke test ao vivo de @rwa/shared: Cenário combinado M1 (Carência 12d 4h + Concentração max 320 EURt)
  const m1Diagnosis = useMemo(() => {
    const mask =
      ComplianceFailureBit[ComplianceErrorCode.SENDER_LOCKUP_ACTIVE] |
      ComplianceFailureBit[ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED];

    return translateDiagnosis(
      {
        allowed: false,
        primaryCode: ComplianceErrorCode.SENDER_LOCKUP_ACTIVE,
        failureMask: mask,
        maxAllowedAmount: 320n * TOKEN_SCALE,
        lockupRemainingSeconds: 12n * 86_400n + 4n * 3_600n,
        kycExpiredSinceSeconds: 0n,
        senderJurisdiction: 76,
        recipientJurisdiction: 76,
      },
      {
        tokenSymbol: "EURt",
        maxConcentrationBps: 2000,
      },
    );
  }, []);

  // Smoke test ao vivo de @rwa/shared: Modelo econômico do Dia 30 (30 EURt @ 1,10 USDt/EURt, proposta 32,34 USDt)
  const day30Economics = useMemo(
    () =>
      evaluateProposalEconomics({
        baseAmount: 30n * TOKEN_SCALE,
        referencePricePerUnit: 1_100_000n, // 1,100000 USDt/EURt
        proposedGrossTotal: 32_340_000n, // 32,340000 USDt
        remainingSecondsToMaturity: 150n * 86_400n, // Dia 30 (150 dias restantes)
        quoteSymbol: "USDt",
      }),
    [],
  );

  const syncedAbiStats = useMemo(
    () =>
      Object.entries(CONTRACT_ABIS).map(([name, abi]) => ({
        name,
        entries: abi.length,
      })),
    [],
  );

  const currentTab =
    PLANNED_TABS.find((t) => t.id === activeTab) ?? PLANNED_TABS[0];

  const handleSelectChain = (targetId: SupportedChainId) => {
    setSelectedChainId(targetId);
    if (isWalletConnected && walletChainId !== targetId) {
      switchChain({ chainId: targetId });
    }
  };

  const handleConnectMetaMask = () => {
    const injectedConnector = connectors[0];
    if (injectedConnector) {
      connect({ connector: injectedConnector, chainId: selectedChainId });
    }
  };

  const handleSwitchToSelectedChain = () => {
    if (isWalletConnected) {
      switchChain({ chainId: selectedChainId });
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      {/* Cabeçalho Institucional */}
      <header className="border-b border-slate-200 bg-white/95 backdrop-blur sticky top-0 z-20">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 py-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-start sm:items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-slate-900 text-white flex items-center justify-center font-semibold tracking-tight text-sm shrink-0">
              RWA
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base sm:text-lg font-semibold text-slate-900 tracking-tight">
                  Vault.eng · Protocolo de Ativos Tokenizados Regulados
                </h1>
                <span className="inline-flex items-center rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 ring-1 ring-inset ring-indigo-200">
                  Fase 2 · Smoke Test
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Ativos fictícios <span className="font-medium text-slate-700">EURt · USDt · GBPt</span> · Compliance on-chain &amp; Mercado Secundário Fechado
              </p>
            </div>
          </div>

          {/* Controles de Rede, Bloco Ao Vivo e Carteira */}
          <div className="flex flex-wrap items-center gap-2.5">
            {/* Indicador Ao Vivo do Bloco (Modo Zero-Carteira) */}
            <div
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs"
              title={`Leitura pública via RPC (${activeChainMeta.name}) sem carteira conectada`}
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
                  ? "lendo…"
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

            {/* Botão Trocar para a rede selecionada em 1 clique */}
            {isWrongWalletChain && (
              <button
                type="button"
                onClick={handleSwitchToSelectedChain}
                disabled={isSwitching}
                className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-600 transition-colors disabled:opacity-60 cursor-pointer"
              >
                {isSwitching ? "Trocando…" : `Trocar para ${activeChainMeta.name}`}
              </button>
            )}

            {/* Conexão MetaMask / Injected (renderizada com guarda pós-hidratação) */}
            {isWalletConnected && address ? (
              <div className="inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs">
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
                className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 transition-colors disabled:opacity-60 cursor-pointer"
              >
                {hasMounted && isConnecting ? "Conectando…" : "Conectar MetaMask"}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-8 space-y-8">
        {hasMounted && connectError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <strong className="font-semibold">Conexão de carteira:</strong>{" "}
            {connectError.message}. O modo leitura zero-carteira continua ativo normalmente.
          </div>
        )}

        {/* Faixa de Status de Rede e Deploy */}
        <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Rede Ativa (Leitura Pública)
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                {activeChainMeta.tierBadge}
              </span>
            </div>
            <p className="mt-2 text-lg font-semibold text-slate-900">
              {activeChainMeta.name}{" "}
              <span className="text-sm font-mono font-normal text-slate-500">
                (Chain ID {activeChainMeta.id})
              </span>
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {activeChainMeta.description}
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Modo Zero-Carteira (viem)
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  blockNumber !== undefined
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-amber-50 text-amber-700"
                }`}
              >
                {blockNumber !== undefined ? "Online" : "Verificando"}
              </span>
            </div>
            <p className="mt-2 text-lg font-mono font-semibold text-slate-900">
              {blockNumber !== undefined
                ? `Bloco #${blockNumber.toLocaleString("pt-BR")}`
                : isBlockError
                  ? "Falha no RPC"
                  : "Consultando RPC…"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              Fallback automático para RPC público — sem exigir extensão conectada.
            </p>
          </div>

          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Contratos &amp; ABIs Sincronizados
              </span>
              <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                {syncedAbiStats.length} Interfaces
              </span>
            </div>
            <p className="mt-2 text-lg font-semibold text-slate-900">
              {isDeployed ? "Contratos Publicados" : "Aguardando Deploy (Fases 3–6)"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {contracts.eurt && getExplorerAddressUrl(selectedChainId, contracts.eurt)
                ? "Endereços ativos registrados para esta rede."
                : "Pipeline sync:abi validado; endereços serão preenchidos após deploy."}
            </p>
          </div>
        </section>

        {/* Esqueleto das 4 Abas Planejadas */}
        <section className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
          <div className="border-b border-slate-200 bg-slate-50/70 px-4 sm:px-6 pt-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Módulos do dApp (Esqueleto de Navegação — Fases 3 a 8)
              </h2>
              <span className="text-xs text-slate-500">
                4 abas preparadas
              </span>
            </div>
            <nav className="flex flex-wrap gap-2" aria-label="Módulos do protocolo">
              {PLANNED_TABS.map((tab) => {
                const isActive = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`rounded-t-lg border border-b-0 px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                      isActive
                        ? "border-slate-200 bg-white text-indigo-700 -mb-px"
                        : "border-transparent bg-transparent text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                      {tab.phaseBadge}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-slate-900">
                {currentTab.label}
              </h3>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
                Pronto para integração · {currentTab.phaseBadge}
              </span>
            </div>
            <p className="mt-2 text-sm text-slate-600">{currentTab.summary}</p>
            <ul className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
              {currentTab.deliverables.map((item) => (
                <li
                  key={item}
                  className="rounded-xl border border-slate-200/80 bg-slate-50 px-3.5 py-3 text-xs text-slate-700"
                >
                  {item}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Verificação Ao Vivo da Integração @rwa/shared */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Smoke Test de Integração do Workspace{" "}
                <code className="rounded bg-slate-200/70 px-1.5 py-0.5 font-mono text-sm text-slate-800">
                  @rwa/shared
                </code>
              </h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Validação em tempo real de{" "}
                <code className="font-mono">shared/errorCatalog.ts</code> importado via npm workspaces no Next.js.
              </p>
            </div>
            <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
              Integração web ↔ shared OK
            </span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Card 1: Diagnóstico Multi-Falha M1 */}
            <article className="rounded-2xl border border-rose-200 bg-white p-5 shadow-xs space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center rounded-md bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                    Cenário M1 · Múltiplas Falhas Simultâneas
                  </span>
                  <h3 className="mt-1.5 text-sm font-semibold text-slate-900">
                    W6 (em carência de 12d 4h) → W8 (teto disponível 320,00 EURt)
                  </h3>
                </div>
                <div className="text-right font-mono text-xs text-slate-600 shrink-0">
                  <div>
                    mask: <strong className="text-rose-700">{m1Diagnosis.failureMaskHex}</strong>
                  </div>
                  <div>
                    primary: <strong>#{m1Diagnosis.primaryCode}</strong>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                {m1Diagnosis.failures.map((failure, index) => (
                  <div
                    key={failure.id}
                    className={`rounded-xl border p-3.5 text-xs ${
                      index === 0
                        ? "border-rose-200 bg-rose-50/70"
                        : "border-amber-200 bg-amber-50/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="font-semibold text-slate-900">
                        {index + 1}. {failure.titlePtBr}
                      </span>
                      <span className="font-mono text-[11px] text-slate-600">
                        {failure.id} ({failure.bitHex})
                      </span>
                    </div>
                    <p className="mt-1 text-slate-700">{failure.messagePtBr}</p>
                    <p className="mt-1.5 font-medium text-slate-900">
                      Ação recomendada: {failure.actionPtBr}
                    </p>
                    {failure.suggestedMaxAmount !== undefined && (
                      <div className="mt-2 inline-flex items-center rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 border border-slate-200">
                        Ajuste sugerido:{" "}
                        {formatTokenAmountPtBr(failure.suggestedMaxAmount)} EURt
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </article>

            {/* Card 2: Cálculo Econômico do Dia 30 (30 EURt) */}
            <article className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-xs space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                    Modelo Econômico · Dia 30 (150d restantes)
                  </span>
                  <h3 className="mt-1.5 text-sm font-semibold text-slate-900">
                    Venda de 30,00 EURt @ 1,10 USDt/EURt · Proposta 32,34 USDt
                  </h3>
                </div>
                <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-[11px] font-semibold text-white shrink-0">
                  {day30Economics.priceBand}
                </span>
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 text-xs">
                <p className="font-semibold text-emerald-950">
                  {day30Economics.alertTitlePtBr}
                </p>
                <p className="mt-1 text-emerald-900">
                  {day30Economics.alertMessagePtBr}
                </p>
              </div>

              <dl className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200/70">
                  <dt className="text-slate-500">Valor de Referência (V_ref)</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                    {formatTokenAmountPtBr(day30Economics.referenceValue)} USDt
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200/70">
                  <dt className="text-slate-500">
                    Resgate Direto ({formatBpsPercentPtBr(day30Economics.earlyExitPenaltyBps)} pen.)
                  </dt>
                  <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                    {formatTokenAmountPtBr(day30Economics.directRedemptionNet)} USDt
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200/70">
                  <dt className="text-slate-500">Corredor (P_min → P_max)</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                    {formatTokenAmountPtBr(day30Economics.sellerFloorPrice)} →{" "}
                    {formatTokenAmountPtBr(day30Economics.buyerCeilingPrice)}
                  </dd>
                </div>
                <div className="rounded-lg bg-slate-50 p-2.5 border border-slate-200/70">
                  <dt className="text-slate-500">Receita Plataforma (1,00%)</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-slate-900">
                    {formatTokenAmountPtBr(day30Economics.platformTotalFee)} USDt
                  </dd>
                </div>
                <div className="rounded-lg bg-emerald-50/50 p-2.5 border border-emerald-200/70">
                  <dt className="text-emerald-800">Líquido Vendedor</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-emerald-950">
                    {formatTokenAmountPtBr(day30Economics.sellerNetProceeds)} USDt (+
                    {formatTokenAmountPtBr(day30Economics.sellerGainVsDirect)})
                  </dd>
                </div>
                <div className="rounded-lg bg-emerald-50/50 p-2.5 border border-emerald-200/70">
                  <dt className="text-emerald-800">Total Comprador</dt>
                  <dd className="mt-0.5 font-mono font-semibold text-emerald-950">
                    {formatTokenAmountPtBr(day30Economics.buyerTotalOutlay)} USDt (econ.{" "}
                    {formatTokenAmountPtBr(day30Economics.buyerGainVsPrimary)})
                  </dd>
                </div>
              </dl>
            </article>
          </div>

          {/* Pipeline de ABIs Tipados */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                ABIs Tipados Sincronizados (Foundry →{" "}
                <code className="font-mono lowercase">web/src/abi/</code>)
              </h3>
              <span className="text-xs text-slate-500">
                Inferência estrita <code className="font-mono">as const</code> para viem/wagmi
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {syncedAbiStats.map((item) => (
                <span
                  key={item.name}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-mono text-slate-800"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  {item.name}Abi
                  <span className="text-slate-500">({item.entries})</span>
                </span>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* Rodapé com Aviso de Escopo */}
      <footer className="border-t border-slate-200 bg-white py-5 mt-8">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500">
          <p>
            Protótipo acadêmico em rede de testes com ativos fictícios (EURt, USDt, GBPt). Controles técnicos on-chain não equivalem a certificação ou autorização regulatória.
          </p>
          <span className="font-mono text-slate-400 shrink-0">
            Zero PII On-Chain · LGPD
          </span>
        </div>
      </footer>
    </div>
  );
}
