"use client";

import { useEffect, useMemo, useState } from "react";
import { isAddress, type Address } from "viem";
import {
  usePublicClient,
  useReadContract,
  useWriteContract,
} from "wagmi";
import {
  ComplianceErrorCode,
  formatBpsPercentPtBr,
  translateDiagnosis,
  type ComplianceDiagnosis,
} from "@rwa/shared";
import {
  ComplianceEngineAbi,
  RegulatedTokenAbi,
  SecondaryMarketAbi,
} from "@/abi";
import {
  getContractsForChain,
  getDemoWalletsForChain,
  getDeploymentForChain,
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import {
  formatTokenAmount,
  formatTokenInput,
  parseTokenAmount,
  shortenAddress,
} from "@/lib/format";
import {
  DEMO_PERSONA_CATALOG,
  DEMO_WALLET_IDS,
  REGULATED_TOKENS,
  callSandboxExecute,
  type RegulatedTokenSymbol,
  type SandboxPersonaId,
} from "@/lib/protocol";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

interface QuickScenario {
  id: string;
  label: string;
  badge: string;
  badgeClass: string;
  token: RegulatedTokenSymbol;
  fromPersona: SandboxPersonaId;
  toPersona: SandboxPersonaId;
  amountInput: string;
  hint: string;
}

const QUICK_SCENARIOS: readonly QuickScenario[] = [
  {
    id: "valid-p2p",
    label: "1. Válida (W1 → W2, 10 EURt)",
    badge: "Aprovada",
    badgeClass: "bg-emerald-100 text-emerald-800",
    token: "EURt",
    fromPersona: "W1",
    toPersona: "W2",
    amountInput: "10",
    hint: "Ambas carteiras aprovadas, jurisdições BR/PT permitidas, sem carência.",
  },
  {
    id: "unregistered",
    label: "2. Não cadastrada (W1 → W3)",
    badge: "Bloqueada",
    badgeClass: "bg-rose-100 text-rose-800",
    token: "EURt",
    fromPersona: "W1",
    toPersona: "W3",
    amountInput: "10",
    hint: "W3 possui status NONE no IdentityRegistry.",
  },
  {
    id: "multi-m1",
    label: "3. Multi-falha M1 (W6 → W8, 500 EURt)",
    badge: "Mask 0x0C00",
    badgeClass: "bg-rose-100 text-rose-800",
    token: "EURt",
    fromPersona: "W6",
    toPersona: "W8",
    amountInput: "500",
    hint: "Carência ativa em W6 + concentração excedida em W8 (margem máx. 320 EURt).",
  },
  {
    id: "concentration-edge",
    label: "4. Fronteira Concentração (W1 → W8, 320,000001)",
    badge: "6 casas",
    badgeClass: "bg-amber-100 text-amber-800",
    token: "EURt",
    fromPersona: "W1",
    toPersona: "W8",
    amountInput: "320,000001",
    hint: "Ultrapassa o teto exato de 20% (2.000,000000 EURt) por 1 unidade atômica (0,000001).",
  },
  {
    id: "kyc-expired",
    label: "5. KYC Expirado (W5 → W2)",
    badge: "Expiração Auto",
    badgeClass: "bg-rose-100 text-rose-800",
    token: "EURt",
    fromPersona: "W5",
    toPersona: "W2",
    amountInput: "10",
    hint: "W5 expira automaticamente sem transação de revogação.",
  },
] as const;

export function DirectTransferTab({
  chainId,
  executionMode,
  sandboxEnabledForChain,
  sandboxPersona,
  onSelectSandboxPersona,
  connectedAddress,
  walletChainId,
  refreshNonce,
  onRefreshGlobal,
}: TabCommonProps) {
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const deployment = getDeploymentForChain(chainId);
  const demoWallets = getDemoWalletsForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [selectedToken, setSelectedToken] =
    useState<RegulatedTokenSymbol>("EURt");
  const [readonlyFromPersona, setReadonlyFromPersona] =
    useState<SandboxPersonaId>("W1");
  const [recipientInput, setRecipientInput] = useState<string>(
    () => demoWallets?.W2 ?? "",
  );
  const [amountInput, setAmountInput] = useState<string>("10");
  const [busyAction, setBusyAction] = useState<
    "transfer" | "bypass" | "audit" | null
  >(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);

  // Sincroniza destinatário padrão e limpa feedback ao trocar de rede (AUD7-04)
  useEffect(() => {
    setRecipientInput(demoWallets?.W2 ?? "");
    setFeedback(null);
  }, [chainId, demoWallets]);

  // Limpa feedback ao trocar o modo de execução (AUD7-04)
  useEffect(() => {
    setFeedback(null);
  }, [executionMode]);

  const tokenMeta =
    REGULATED_TOKENS.find((t) => t.symbol === selectedToken) ??
    REGULATED_TOKENS[0];
  const tokenAddress = contracts[tokenMeta.contractKey];

  // Determina o endereço remetente conforme o modo de execução (suportando ADMIN -> deployer)
  const activeSenderAddress: Address | undefined = useMemo(() => {
    if (executionMode === "wallet" && connectedAddress) {
      return connectedAddress;
    }
    const personaToUse =
      executionMode === "sandbox" ? sandboxPersona : readonlyFromPersona;
    if (personaToUse === "ADMIN") {
      return deployment.deployer ?? undefined;
    }
    return demoWallets?.[personaToUse];
  }, [
    executionMode,
    connectedAddress,
    sandboxPersona,
    readonlyFromPersona,
    deployment.deployer,
    demoWallets,
  ]);

  const validRecipientAddress: Address | undefined = useMemo(() => {
    const trimmed = recipientInput.trim();
    return isAddress(trimmed) ? (trimmed as Address) : undefined;
  }, [recipientInput]);

  const parsedAmount = useMemo(
    () => parseTokenAmount(amountInput),
    [amountInput],
  );

  // Leituras ao vivo: saldo remetente, saldo escrow, totalSupply e maxConcentrationBps
  const { data: senderBalance, refetch: refetchSenderBalance } = useReadContract({
    chainId,
    address: tokenAddress ?? undefined,
    abi: RegulatedTokenAbi,
    functionName: "balanceOf",
    args: activeSenderAddress ? [activeSenderAddress] : undefined,
    query: {
      enabled: Boolean(isDeployed && tokenAddress && activeSenderAddress),
    },
  });

  const { data: senderEscrowed, refetch: refetchSenderEscrowed } =
    useReadContract({
      chainId,
      address: contracts.secondaryMarket ?? undefined,
      abi: SecondaryMarketAbi,
      functionName: "escrowedBalanceOf",
      args:
        tokenAddress && activeSenderAddress
          ? [tokenAddress, activeSenderAddress]
          : undefined,
      query: {
        enabled: Boolean(
          isDeployed &&
            contracts.secondaryMarket &&
            tokenAddress &&
            activeSenderAddress,
        ),
      },
    });

  const { data: totalSupply, refetch: refetchSupply } = useReadContract({
    chainId,
    address: tokenAddress ?? undefined,
    abi: RegulatedTokenAbi,
    functionName: "totalSupply",
    query: {
      enabled: Boolean(isDeployed && tokenAddress),
    },
  });

  const { data: maxConcentrationBps } = useReadContract({
    chainId,
    address: contracts.complianceEngine ?? undefined,
    abi: ComplianceEngineAbi,
    functionName: "maxConcentrationBps",
    query: {
      enabled: Boolean(isDeployed && contracts.complianceEngine),
    },
  });

  const { data: recipientBalance, refetch: refetchRecipientBalance } =
    useReadContract({
      chainId,
      address: tokenAddress ?? undefined,
      abi: RegulatedTokenAbi,
      functionName: "balanceOf",
      args: validRecipientAddress ? [validRecipientAddress] : undefined,
      query: {
        enabled: Boolean(isDeployed && tokenAddress && validRecipientAddress),
      },
    });

  // Diagnóstico pré-voo em tempo real: ComplianceEngine.simulateTransfer()
  const {
    data: rawDiagnosis,
    isFetching: isSimulating,
    refetch: refetchDiagnosis,
  } = useReadContract({
    chainId,
    address: contracts.complianceEngine ?? undefined,
    abi: ComplianceEngineAbi,
    functionName: "simulateTransfer",
    args:
      tokenAddress &&
      activeSenderAddress &&
      validRecipientAddress &&
      parsedAmount !== null
        ? [tokenAddress, activeSenderAddress, validRecipientAddress, parsedAmount]
        : undefined,
    query: {
      enabled: Boolean(
        isDeployed &&
          contracts.complianceEngine &&
          tokenAddress &&
          activeSenderAddress &&
          validRecipientAddress &&
          parsedAmount !== null,
      ),
    },
  });

  // Revalida quando houver mutação em qualquer aba
  useEffect(() => {
    if (refreshNonce === 0) return;
    void Promise.all([
      refetchSenderBalance(),
      refetchSenderEscrowed(),
      refetchSupply(),
      refetchRecipientBalance(),
      refetchDiagnosis(),
    ]);
  }, [
    refreshNonce,
    refetchSenderBalance,
    refetchSenderEscrowed,
    refetchSupply,
    refetchRecipientBalance,
    refetchDiagnosis,
  ]);

  const translatedDiagnosis = useMemo(() => {
    if (!rawDiagnosis) return null;
    const diag: ComplianceDiagnosis = {
      allowed: rawDiagnosis.allowed,
      primaryCode: Number(rawDiagnosis.primaryCode),
      failureMask: Number(rawDiagnosis.failureMask),
      maxAllowedAmount: rawDiagnosis.maxAllowedAmount,
      lockupRemainingSeconds: rawDiagnosis.lockupRemainingSeconds,
      kycExpiredSinceSeconds: rawDiagnosis.kycExpiredSinceSeconds,
      recipientKycExpiredSinceSeconds:
        rawDiagnosis.recipientKycExpiredSinceSeconds,
      senderJurisdiction: Number(rawDiagnosis.senderJurisdiction),
      recipientJurisdiction: Number(rawDiagnosis.recipientJurisdiction),
    };
    return translateDiagnosis(diag, {
      tokenSymbol: selectedToken,
      maxConcentrationBps:
        maxConcentrationBps !== undefined ? Number(maxConcentrationBps) : 2000,
    });
  }, [rawDiagnosis, selectedToken, maxConcentrationBps]);

  const concentrationCap = useMemo(() => {
    if (totalSupply === undefined) return undefined;
    const bps =
      maxConcentrationBps !== undefined ? BigInt(maxConcentrationBps) : 2000n;
    return (totalSupply * bps) / 10_000n;
  }, [totalSupply, maxConcentrationBps]);

  const hasConcentrationFailure = useMemo(() => {
    if (!translatedDiagnosis || translatedDiagnosis.allowed) return false;
    return translatedDiagnosis.failures.some(
      (f) => f.code === ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED,
    );
  }, [translatedDiagnosis]);

  const maxAllowedToSuggest =
    rawDiagnosis && rawDiagnosis.maxAllowedAmount > 0n
      ? rawDiagnosis.maxAllowedAmount
      : null;

  const canWrite =
    (executionMode === "sandbox" && sandboxEnabledForChain) ||
    (executionMode === "wallet" &&
      Boolean(connectedAddress) &&
      walletChainId === chainId);

  const isSandboxAdminSender =
    executionMode === "sandbox" && sandboxPersona === "ADMIN";
  const canWriteTransfer = canWrite && !isSandboxAdminSender;

  const applyQuickScenario = (scenario: QuickScenario) => {
    setSelectedToken(scenario.token);
    setAmountInput(scenario.amountInput);
    if (executionMode === "sandbox") {
      onSelectSandboxPersona(scenario.fromPersona);
    } else if (executionMode === "readonly") {
      setReadonlyFromPersona(scenario.fromPersona);
    }
    if (demoWallets && scenario.toPersona !== "ADMIN") {
      setRecipientInput(demoWallets[scenario.toPersona]);
    }
    setFeedback(null);
  };

  const handleExecuteTransfer = async (forceDirect: boolean) => {
    if (!tokenAddress || !validRecipientAddress || parsedAmount === null) {
      return;
    }

    setBusyAction(forceDirect ? "bypass" : "transfer");
    setFeedback(null);

    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          action: "transfer",
          chainId,
          token: selectedToken,
          persona: sandboxPersona,
          to: validRecipientAddress,
          amount: parsedAmount.toString(),
          forceDirect,
        });

        setFeedback({
          kind:
            res.receiptStatus === "success"
              ? "success"
              : res.receiptStatus === "reverted"
                ? "reverted"
                : "error",
          title:
            res.receiptStatus === "success"
              ? `Transferência de ${formatTokenAmount(parsedAmount)} ${selectedToken} concluída`
              : res.receiptStatus === "reverted"
                ? "Prova de Burla: Contrato Reverteu On-Chain!"
                : "Transferência recusada",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
        onRefreshGlobal();
        return;
      }

      if (executionMode === "wallet") {
        if (!connectedAddress || walletChainId !== chainId) {
          setFeedback({
            kind: "error",
            title: "Carteira não conectada na rede ativa",
            message:
              "Conecte sua MetaMask e selecione a mesma rede no cabeçalho antes de assinar.",
          });
          return;
        }

        // Em forceDirect, captura o motivo via simulateContract antes de enviar com gas fixo
        let preSimErr: unknown = null;
        if (forceDirect && publicClient) {
          try {
            await publicClient.simulateContract({
              address: tokenAddress,
              abi: RegulatedTokenAbi,
              functionName: "transfer",
              args: [validRecipientAddress, parsedAmount],
              account: connectedAddress,
            });
          } catch (err) {
            preSimErr = err;
          }
        }

        const txHash = await writeContractAsync({
          chainId,
          address: tokenAddress,
          abi: RegulatedTokenAbi,
          functionName: "transfer",
          args: [validRecipientAddress, parsedAmount],
          ...(forceDirect ? { gas: 150_000n } : {}),
        });

        const receipt = publicClient
          ? await publicClient.waitForTransactionReceipt({ hash: txHash })
          : null;

        if (receipt?.status === "reverted") {
          const decoded = decodeProtocolError(
            preSimErr ?? new Error("Reverted on-chain"),
            {
              tokenSymbol: selectedToken,
              maxConcentrationBps:
                maxConcentrationBps !== undefined
                  ? Number(maxConcentrationBps)
                  : 2000,
            },
          );
          setFeedback({
            kind: "reverted",
            title: "Prova de Burla: Contrato Reverteu On-Chain!",
            message:
              "A transação foi minerada na rede com status = 0, provando que a regra de compliance vive no contrato inteligente (e não apenas na interface).",
            txHash,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: decoded.translated,
            errorName: decoded.errorName,
          });
        } else {
          setFeedback({
            kind: "success",
            title: `Transferência de ${formatTokenAmount(parsedAmount)} ${selectedToken} concluída`,
            message: "Transação confirmada on-chain pela sua carteira.",
            txHash,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
          });
        }
        onRefreshGlobal();
      }
    } catch (err) {
      const decoded = decodeProtocolError(err, {
        tokenSymbol: selectedToken,
        maxConcentrationBps:
          maxConcentrationBps !== undefined
            ? Number(maxConcentrationBps)
            : 2000,
      });
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAuditBlock = async () => {
    if (
      !contracts.complianceEngine ||
      !tokenAddress ||
      !activeSenderAddress ||
      !validRecipientAddress ||
      parsedAmount === null
    ) {
      return;
    }

    setBusyAction("audit");
    setFeedback(null);

    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          action: "auditTransferAttempt",
          chainId,
          token: selectedToken,
          persona: "ADMIN",
          from: activeSenderAddress,
          to: validRecipientAddress,
          amount: parsedAmount.toString(),
        });

        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? "Bloqueio registrado na trilha auditável!"
            : "Falha no registro de auditoria",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
        });
        onRefreshGlobal();
        return;
      }

      if (executionMode === "wallet" && connectedAddress) {
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.complianceEngine,
          abi: ComplianceEngineAbi,
          functionName: "auditTransferAttempt",
          args: [
            tokenAddress,
            activeSenderAddress,
            validRecipientAddress,
            parsedAmount,
          ],
        });
        if (publicClient) {
          await publicClient.waitForTransactionReceipt({ hash: txHash });
        }
        setFeedback({
          kind: "success",
          title: "Evento TransferAttemptBlocked emitido on-chain!",
          message:
            "A tentativa bloqueada foi registrada na trilha auditável sem movimentar fundos (visível na aba Auditoria & Provas).",
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
        onRefreshGlobal();
      }
    } catch (err) {
      const decoded = decodeProtocolError(err, {
        tokenSymbol: selectedToken,
        maxConcentrationBps:
          maxConcentrationBps !== undefined
            ? Number(maxConcentrationBps)
            : 2000,
      });
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (!isDeployed) {
    return (
      <EmptyDeploymentNotice
        chainId={chainId}
        moduleName="Transferência Direta"
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* 5 Botões de Cenários Rápidos para Pitch */}
      <section className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-700">
              Cenários Rápidos de Demonstração (1 clique)
            </h3>
            <p className="text-xs text-slate-500">
              Preenche automaticamente ativo, remetente sintético, destinatário e valor exato (6 casas decimais).
            </p>
          </div>
          <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-medium text-slate-600 border border-slate-200">
            W1..W9 = apelidos sintéticos off-chain (Zero PII)
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
          {QUICK_SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => applyQuickScenario(sc)}
              title={sc.hint}
              className="text-left rounded-xl border border-slate-200 bg-white p-3 hover:border-indigo-400 hover:shadow-xs transition-all cursor-pointer flex flex-col justify-between gap-2"
            >
              <span className="text-xs font-semibold text-slate-900 leading-snug">
                {sc.label}
              </span>
              <span
                className={`self-start rounded-full px-2 py-0.5 text-[10px] font-semibold ${sc.badgeClass}`}
              >
                {sc.badge}
              </span>
            </button>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Formulário de Transferência */}
        <section className="lg:col-span-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-5">
          {/* Seleção de Ativo */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold uppercase tracking-wide text-slate-600">
              1. Ativo Regulado (6 casas decimais)
            </label>
            <div className="grid grid-cols-3 gap-2">
              {REGULATED_TOKENS.map((t) => {
                const active = t.symbol === selectedToken;
                return (
                  <button
                    key={t.symbol}
                    type="button"
                    onClick={() => setSelectedToken(t.symbol)}
                    className={`rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                      active
                        ? "border-indigo-600 bg-indigo-50/70 ring-1 ring-indigo-600"
                        : "border-slate-200 bg-white hover:bg-slate-50"
                    }`}
                  >
                    <div className="text-sm font-bold text-slate-900">
                      {t.symbol}
                    </div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {t.name.split(" ")[0]}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Métricas do Ativo / Saldo */}
          <div className="grid grid-cols-3 gap-2.5 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Saldo disponível</div>
              <div className="mt-0.5 font-mono font-semibold text-slate-900">
                {formatTokenAmount(senderBalance)} {selectedToken}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">Em custódia (Escrow)</div>
              <div className="mt-0.5 font-mono font-semibold text-slate-900">
                {formatTokenAmount(senderEscrowed)} {selectedToken}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[11px] text-slate-500">
                Teto ({formatBpsPercentPtBr(maxConcentrationBps ?? 2000)})
              </div>
              <div className="mt-0.5 font-mono font-semibold text-slate-900">
                {formatTokenAmount(concentrationCap)} {selectedToken}
              </div>
            </div>
          </div>

          {/* Remetente (From) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                2. Remetente (From)
              </label>
              <span className="text-[11px] font-mono text-slate-500">
                {activeSenderAddress ? shortenAddress(activeSenderAddress) : "Não selecionado"}
              </span>
            </div>

            {executionMode === "wallet" ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
                {connectedAddress ? (
                  <span>
                    Sincronizado com sua carteira conectada:{" "}
                    <strong className="font-mono">{connectedAddress}</strong>
                  </span>
                ) : (
                  <span className="text-amber-800">
                    Conecte a MetaMask no cabeçalho ou altere para Modo Sandbox / Somente Leitura.
                  </span>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <select
                  value={
                    executionMode === "sandbox"
                      ? isSandboxAdminSender
                        ? ""
                        : sandboxPersona
                      : readonlyFromPersona
                  }
                  onChange={(e) => {
                    const next = e.target.value as SandboxPersonaId;
                    if (!next) return;
                    if (executionMode === "sandbox") {
                      onSelectSandboxPersona(next);
                    } else {
                      setReadonlyFromPersona(next);
                    }
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900 focus:border-indigo-500 focus:outline-none"
                >
                  {isSandboxAdminSender && (
                    <option value="" disabled>
                      Persona ADMIN (somente compliance/auditoria) — selecione W1..W9 para transferir
                    </option>
                  )}
                  {DEMO_WALLET_IDS.map((id) => {
                    const meta = DEMO_PERSONA_CATALOG.find((p) => p.id === id);
                    const addr = demoWallets?.[id];
                    return (
                      <option key={id} value={id}>
                        {meta?.shortName ?? id} — {addr ? shortenAddress(addr) : "—"}
                      </option>
                    );
                  })}
                  {executionMode === "readonly" && deployment.deployer && (
                    <option value="ADMIN">
                      Admin / Tesouraria (Deployer) — {shortenAddress(deployment.deployer)}
                    </option>
                  )}
                </select>

                {isSandboxAdminSender && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      A persona <strong>ADMIN</strong> é reservada para o Simulador de Compliance (Aba 3) e registro de auditoria (<code className="font-mono">auditTransferAttempt</code>). Troque para <strong>W1..W9</strong> para enviar transferências no Modo Sandbox.
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectSandboxPersona("W1")}
                      className="rounded-lg bg-amber-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-700 shrink-0 cursor-pointer"
                    >
                      Trocar para W1
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Destinatário (To) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                3. Destinatário (To)
              </label>
              {validRecipientAddress && (
                <span className="text-[11px] text-slate-500">
                  Saldo destino:{" "}
                  <strong className="font-mono text-slate-800">
                    {formatTokenAmount(recipientBalance)} {selectedToken}
                  </strong>
                </span>
              )}
            </div>

            {demoWallets && (
              <div className="flex flex-wrap gap-1.5">
                {DEMO_WALLET_IDS.map((id) => {
                  const addr = demoWallets[id];
                  const isSelected =
                    addr &&
                    recipientInput.trim().toLowerCase() === addr.toLowerCase();
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => addr && setRecipientInput(addr)}
                      className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                        isSelected
                          ? "border-indigo-600 bg-indigo-600 text-white"
                          : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {id}
                    </button>
                  );
                })}
              </div>
            )}

            <input
              type="text"
              value={recipientInput}
              onChange={(e) => setRecipientInput(e.target.value)}
              placeholder="0x... ou clique em um chip W1..W9"
              className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none"
            />
            {recipientInput.trim() && !validRecipientAddress && (
              <p className="text-[11px] text-rose-600">
                Informe um endereço EVM válido (42 caracteres iniciando com 0x).
              </p>
            )}
          </div>

          {/* Valor */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                4. Quantidade ({selectedToken})
              </label>
              <span className="text-[11px] text-slate-500">
                Use vírgula para decimais (até 0,000001 {selectedToken}, sem separador de milhar)
              </span>
            </div>
            <div className="relative">
              <input
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
                placeholder="Ex.: 10 ou 320,000001"
                className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 pr-16 font-mono text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
              />
              <span className="pointer-events-none absolute right-3.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500">
                {selectedToken}
              </span>
            </div>
            {parsedAmount === null && (
              <p className="text-[11px] text-rose-600">
                Valor inválido. Utilize números positivos com no máximo 6 casas decimais (ex.: 320,000001).
              </p>
            )}
          </div>
        </section>

        {/* Diagnóstico Acionável em Tempo Real */}
        <section className="lg:col-span-6 space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Diagnóstico Pré-Voo On-Chain
                </h3>
                <p className="text-xs text-slate-500">
                  Consulta em tempo real a{" "}
                  <code className="font-mono">ComplianceEngine.simulateTransfer()</code>
                </p>
              </div>
              {isSimulating && (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 animate-pulse">
                  Simulando…
                </span>
              )}
            </div>

            {!activeSenderAddress ||
            !validRecipientAddress ||
            parsedAmount === null ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5 text-xs text-slate-600 text-center">
                Selecione remetente, destinatário válido e quantidade para visualizar o diagnóstico de compliance em tempo real.
              </div>
            ) : !translatedDiagnosis ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-5 text-xs text-slate-600 text-center">
                Consultando contrato ComplianceEngine na rede…
              </div>
            ) : translatedDiagnosis.allowed ? (
              /* BANNER VERDE — APROVADO */
              <div className="rounded-2xl border border-emerald-300 bg-emerald-50/75 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-white text-xs font-bold">
                      ✓
                    </span>
                    <span className="text-sm font-bold text-emerald-950">
                      {translatedDiagnosis.primary.titlePtBr}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] font-semibold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded">
                    mask: 0x0000
                  </span>
                </div>

                <p className="text-xs text-emerald-900">
                  {translatedDiagnosis.primary.messagePtBr}
                </p>

                {senderBalance !== undefined && parsedAmount > senderBalance && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                    <strong>Atenção de saldo:</strong> a transferência passa nas regras de compliance, mas o saldo disponível ({formatTokenAmount(senderBalance)} {selectedToken}) é inferior ao valor solicitado ({formatTokenAmount(parsedAmount)} {selectedToken}).
                  </div>
                )}

                <div className="pt-1 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={!canWriteTransfer || busyAction !== null}
                    onClick={() => handleExecuteTransfer(false)}
                    title={
                      isSandboxAdminSender
                        ? "Selecione uma persona W1..W9 para assinar transferências no Modo Sandbox."
                        : undefined
                    }
                    className="rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {busyAction === "transfer"
                      ? "Executando on-chain…"
                      : `Executar Transferência (${formatTokenAmount(parsedAmount)} ${selectedToken})`}
                  </button>

                  {!canWrite && (
                    <span className="text-[11px] text-emerald-800">
                      Ative o Modo Sandbox ou conecte sua carteira para enviar.
                    </span>
                  )}
                  {isSandboxAdminSender && (
                    <span className="text-[11px] text-amber-800">
                      Troque a persona de ADMIN para W1..W9 para assinar transferências.
                    </span>
                  )}
                </div>
              </div>
            ) : (
              /* BANNER VERMELHO — BLOQUEADO (COM CHECKLIST MULTI-FALHA) */
              <div className="rounded-2xl border border-rose-300 bg-rose-50/75 p-4 space-y-3.5">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex items-start gap-2.5">
                    <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-600 text-white text-xs font-bold mt-0.5">
                      !
                    </span>
                    <div>
                      <div className="text-sm font-bold text-rose-950">
                        Transferência bloqueada: {translatedDiagnosis.primary.titlePtBr}
                      </div>
                      <p className="text-xs text-rose-900 mt-0.5">
                        {translatedDiagnosis.primary.messagePtBr}
                      </p>
                    </div>
                  </div>
                  <div className="font-mono text-[11px] text-right shrink-0">
                    <div className="rounded bg-rose-200/80 px-2 py-0.5 font-bold text-rose-950">
                      mask: {translatedDiagnosis.failureMaskHex}
                    </div>
                    <div className="text-rose-800 mt-0.5">
                      {translatedDiagnosis.failures.length}{" "}
                      {translatedDiagnosis.failures.length === 1
                        ? "pendência"
                        : "pendências simultâneas"}
                    </div>
                  </div>
                </div>

                {/* Checklist Completo de Falhas Simultâneas */}
                <div className="space-y-2">
                  {translatedDiagnosis.failures.map((item, idx) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-rose-200 bg-white/90 p-3 text-xs space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-slate-900">
                          {idx + 1}. {item.titlePtBr}
                        </span>
                        <span className="font-mono text-[10px] text-rose-800 bg-rose-50 px-1.5 py-0.5 rounded border border-rose-200">
                          {item.id} · {item.bitHex}
                        </span>
                      </div>
                      <p className="text-slate-700">{item.messagePtBr}</p>
                      <p className="font-medium text-slate-900">
                        Ação recomendada: {item.actionPtBr}
                      </p>
                    </div>
                  ))}
                </div>

                {/* Botão de 1 clique para ajustar ao teto de concentração */}
                {hasConcentrationFailure && maxAllowedToSuggest !== null && (
                  <button
                    type="button"
                    onClick={() =>
                      setAmountInput(formatTokenInput(maxAllowedToSuggest))
                    }
                    className="w-full rounded-xl border border-indigo-300 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-900 hover:bg-indigo-100 transition-colors cursor-pointer"
                  >
                    Ajustar valor para {formatTokenAmount(maxAllowedToSuggest)}{" "}
                    {selectedToken} (máximo permitido hoje)
                  </button>
                )}

                {/* Botões de Prova de Burla e Registro em Auditoria */}
                <div className="pt-1 border-t border-rose-200 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!canWriteTransfer || busyAction !== null}
                    onClick={() => handleExecuteTransfer(true)}
                    className="rounded-xl bg-rose-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50 transition-colors cursor-pointer"
                    title={
                      isSandboxAdminSender
                        ? "Troque a persona de ADMIN para W1..W9 para enviar o Teste de Burla."
                        : "Envia transfer() com gas explícito (150.000) contornando eth_estimateGas para provar revert on-chain (status = 0)."
                    }
                  >
                    {busyAction === "bypass"
                      ? "Enviando tentativa direta…"
                      : "Ignorar aviso e enviar direto ao contrato (Teste de Burla)"}
                  </button>

                  <button
                    type="button"
                    disabled={!canWrite || busyAction !== null}
                    onClick={handleAuditBlock}
                    className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {busyAction === "audit"
                      ? "Registrando auditoria…"
                      : "Registrar bloqueio na trilha de auditoria"}
                  </button>
                </div>

                {!canWrite && (
                  <p className="text-[11px] text-rose-800">
                    Para enviar o Teste de Burla ou gravar na trilha de auditoria, selecione o Modo Sandbox ou conecte sua carteira MetaMask.
                  </p>
                )}
              </div>
            )}
          </div>

          {feedback && (
            <ActionFeedbackCard
              feedback={feedback}
              chainId={chainId}
              onDismiss={() => setFeedback(null)}
            />
          )}
        </section>
      </div>
    </div>
  );
}
