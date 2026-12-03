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
  formatPersonaRole,
  type RegulatedTokenSymbol,
  type SandboxPersonaId,
} from "@/lib/protocol";
import { useAdvancedData } from "../PreferencesProvider";
import {
  ActionFeedbackCard,
  EmptyDeploymentNotice,
  type ActionFeedbackState,
  type TabCommonProps,
} from "./types";

interface QuickScenario {
  id: string;
  label: string;
  badgeSimple: string;
  badgeTechnical: string;
  badgeClass: string;
  token: RegulatedTokenSymbol;
  fromPersona: SandboxPersonaId;
  toPersona: SandboxPersonaId;
  amountInput: string;
  hintSimple: string;
  hintTechnical: string;
}

const QUICK_SCENARIOS: readonly QuickScenario[] = [
  {
    id: "valid-p2p",
    label: "1. Válida (W1 → W2, 10 EURt)",
    badgeSimple: "Aprovada",
    badgeTechnical: "Aprovada",
    badgeClass: "bg-success-soft text-success-text border border-success-border",
    token: "EURt",
    fromPersona: "W1",
    toPersona: "W2",
    amountInput: "10",
    hintSimple: "Ambas carteiras aprovadas, países permitidos e sem carência.",
    hintTechnical: "Ambas carteiras aprovadas, jurisdições BR/PT permitidas, sem carência.",
  },
  {
    id: "unregistered",
    label: "2. Não cadastrada (W1 → W3)",
    badgeSimple: "Sem KYC",
    badgeTechnical: "Bloqueada",
    badgeClass: "bg-danger-soft text-danger-text border border-danger-border",
    token: "EURt",
    fromPersona: "W1",
    toPersona: "W3",
    amountInput: "10",
    hintSimple: "W3 ainda não possui cadastro KYC aprovado.",
    hintTechnical: "W3 possui status NONE no IdentityRegistry.",
  },
  {
    id: "multi-m1",
    label: "3. Multi-falha M1 (W6 → W8, 500 EURt)",
    badgeSimple: "2 pendências",
    badgeTechnical: "Mask 0x0C00",
    badgeClass: "bg-danger-soft text-danger-text border border-danger-border",
    token: "EURt",
    fromPersona: "W6",
    toPersona: "W8",
    amountInput: "500",
    hintSimple: "Carência ativa em W6 e limite de concentração excedido em W8 (margem máx. 320 EURt).",
    hintTechnical: "Carência ativa em W6 + concentração excedida em W8 (margem máx. 320 EURt).",
  },
  {
    id: "concentration-edge",
    label: "4. Fronteira Concentração (W1 → W8, 320,000001)",
    badgeSimple: "6 casas",
    badgeTechnical: "6 casas",
    badgeClass: "bg-warning-soft text-warning-text border border-warning-border",
    token: "EURt",
    fromPersona: "W1",
    toPersona: "W8",
    amountInput: "320,000001",
    hintSimple: "Ultrapassa o teto exato de 20% (2.000,000000 EURt) por 0,000001.",
    hintTechnical: "Ultrapassa o teto exato de 20% (2.000,000000 EURt) por 1 unidade atômica (0,000001).",
  },
  {
    id: "kyc-expired",
    label: "5. KYC Expirado (W5 → W2)",
    badgeSimple: "KYC vencido",
    badgeTechnical: "Expiração Auto",
    badgeClass: "bg-danger-soft text-danger-text border border-danger-border",
    token: "EURt",
    fromPersona: "W5",
    toPersona: "W2",
    amountInput: "10",
    hintSimple: "O cadastro de W5 expirou automaticamente pela data de validade.",
    hintTechnical: "W5 expira automaticamente sem transação de revogação.",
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
  const { advancedData } = useAdvancedData();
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
  const [showCustomRecipientInput, setShowCustomRecipientInput] =
    useState<boolean>(false);
  const [amountInput, setAmountInput] = useState<string>("10");
  const [scenariosOpen, setScenariosOpen] = useState<boolean>(false);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<
    "transfer" | "bypass" | "audit" | null
  >(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);

  // Sincroniza destinatário padrão e limpa feedback ao trocar de rede (AUD7-04)
  useEffect(() => {
    setRecipientInput(demoWallets?.W2 ?? "");
    setSelectedScenarioId(null);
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

  const activeSenderMeta = useMemo(() => {
    if (executionMode === "wallet") return null;
    const personaId =
      executionMode === "sandbox" ? sandboxPersona : readonlyFromPersona;
    return DEMO_PERSONA_CATALOG.find((p) => p.id === personaId) ?? null;
  }, [executionMode, sandboxPersona, readonlyFromPersona]);

  const validRecipientAddress: Address | undefined = useMemo(() => {
    const trimmed = recipientInput.trim();
    return isAddress(trimmed) ? (trimmed as Address) : undefined;
  }, [recipientInput]);

  const selectedRecipientWalletId = useMemo(() => {
    if (!demoWallets || !validRecipientAddress) return null;
    const lower = validRecipientAddress.toLowerCase();
    for (const id of DEMO_WALLET_IDS) {
      if (demoWallets[id]?.toLowerCase() === lower) {
        return id;
      }
    }
    return null;
  }, [demoWallets, validRecipientAddress]);

  const selectedRecipientMeta = useMemo(() => {
    if (!selectedRecipientWalletId) return null;
    return (
      DEMO_PERSONA_CATALOG.find((p) => p.id === selectedRecipientWalletId) ??
      null
    );
  }, [selectedRecipientWalletId]);

  const parsedAmount = useMemo(
    () => parseTokenAmount(amountInput),
    [amountInput],
  );

  // Derivação 100% determinística do cenário aplicado comparando todo o estado atual
  // (token, remetente/persona, destinatário e valor exato) contra cada preset.
  // Se o usuário alterar qualquer campo (inclusive pela barra lateral), o selo desaparece imediatamente.
  const matchedScenario = useMemo(() => {
    if (!demoWallets || !validRecipientAddress || parsedAmount === null) {
      return null;
    }
    const recipientLower = validRecipientAddress.toLowerCase();
    const senderLower = activeSenderAddress?.toLowerCase();

    return (
      QUICK_SCENARIOS.find((scenario) => {
        if (selectedToken !== scenario.token) return false;

        const scenarioAmount = parseTokenAmount(scenario.amountInput);
        if (scenarioAmount === null || parsedAmount !== scenarioAmount) {
          return false;
        }

        const expectedToAddr =
          scenario.toPersona !== "ADMIN"
            ? demoWallets[scenario.toPersona]?.toLowerCase()
            : undefined;
        if (!expectedToAddr || recipientLower !== expectedToAddr) {
          return false;
        }

        if (executionMode === "sandbox") {
          return sandboxPersona === scenario.fromPersona;
        }
        if (executionMode === "readonly") {
          return readonlyFromPersona === scenario.fromPersona;
        }
        const expectedFromAddr =
          scenario.fromPersona !== "ADMIN"
            ? demoWallets[scenario.fromPersona]?.toLowerCase()
            : deployment.deployer?.toLowerCase();
        return Boolean(
          senderLower && expectedFromAddr && senderLower === expectedFromAddr,
        );
      }) ?? null
    );
  }, [
    demoWallets,
    validRecipientAddress,
    parsedAmount,
    activeSenderAddress,
    selectedToken,
    executionMode,
    sandboxPersona,
    readonlyFromPersona,
    deployment.deployer,
  ]);

  // Limpa selectedScenarioId se o estado atual divergir (ex.: alteração via barra lateral)
  useEffect(() => {
    if (selectedScenarioId && matchedScenario?.id !== selectedScenarioId) {
      setSelectedScenarioId(null);
    }
  }, [selectedScenarioId, matchedScenario]);

  const activeScenario = matchedScenario;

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
    setShowCustomRecipientInput(false);
    setSelectedScenarioId(scenario.id);
    setFeedback(null);
  };

  const handleManualTokenChange = (sym: RegulatedTokenSymbol) => {
    setSelectedScenarioId(null);
    setSelectedToken(sym);
  };

  const handleManualSenderChange = (next: SandboxPersonaId) => {
    setSelectedScenarioId(null);
    if (executionMode === "sandbox") {
      onSelectSandboxPersona(next);
    } else {
      setReadonlyFromPersona(next);
    }
  };

  const handleManualRecipientChange = (next: string) => {
    setSelectedScenarioId(null);
    setRecipientInput(next);
  };

  const handleManualAmountChange = (next: string) => {
    setSelectedScenarioId(null);
    setAmountInput(next);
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
                ? "Prova de Burla: Contrato Reverteu na Rede!"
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
              "Conecte sua MetaMask e selecione a mesma rede no painel lateral antes de assinar.",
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
            title: "Prova de Burla: Contrato Reverteu na Rede!",
            message:
              "A transação foi recusada diretamente pelo contrato inteligente, provando que a regra de compliance vive na blockchain (e não apenas na interface).",
            txHash,
            explorerUrl: getExplorerTxUrl(chainId, txHash),
            decodedError: decoded.translated,
            errorName: decoded.errorName,
          });
        } else {
          setFeedback({
            kind: "success",
            title: `Transferência de ${formatTokenAmount(parsedAmount)} ${selectedToken} concluída`,
            message: "Transação confirmada na rede pela sua carteira.",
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
          title: "Bloqueio registrado na trilha de auditoria!",
          message:
            "A tentativa bloqueada foi registrada na trilha auditável sem movimentar fundos (visível na aba Auditoria, Provas & Lastro).",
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
      {/* Painel Retrátil: Cenários Rápidos de Demonstração (recolhido por padrão) */}
      <section className="vault-card rounded-2xl overflow-hidden">
        <button
          type="button"
          onClick={() => setScenariosOpen((prev) => !prev)}
          aria-expanded={scenariosOpen}
          aria-controls="quick-scenarios-panel"
          className="w-full px-5 sm:px-6 py-4.5 flex items-center justify-between gap-3 text-left hover:bg-elevated-soft/45 transition-colors duration-150 cursor-pointer"
        >
          <div className="min-w-0 flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <h2 className="font-serif text-xl font-semibold tracking-tight text-ink">
              Cenários Rápidos de Demonstração
            </h2>
            <span className="rounded-full bg-gold-soft border border-gold-border px-3 py-0.5 font-mono text-xs font-semibold text-gold">
              {QUICK_SCENARIOS.length} cenários
            </span>
            {activeScenario && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-elevated-soft border border-active/60 px-3 py-0.5 text-xs font-semibold text-ink truncate max-w-[280px] sm:max-w-none">
                <span className="h-2 w-2 rounded-full bg-gold shrink-0" />
                Aplicado: {activeScenario.label}
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden md:inline text-xs sm:text-sm text-ink-muted">
              {scenariosOpen ? "Recolher presets" : "Expandir presets (1 clique)"}
            </span>
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-subtle bg-elevated-soft text-ink-secondary">
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className={`h-4 w-4 transition-transform duration-200 ease-out ${
                  scenariosOpen ? "rotate-180 text-gold" : ""
                }`}
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </span>
          </div>
        </button>

        <div
          id="quick-scenarios-panel"
          className={`grid transition-[grid-template-rows] duration-200 ease-out ${
            scenariosOpen ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          }`}
        >
          <div className="overflow-hidden">
            <div className="px-5 sm:px-6 pb-6 pt-4 border-t border-subtle space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-ink-secondary">
                  Preenche automaticamente ativo, remetente, destinatário e valor exato (até 6 casas decimais).
                </p>
                <span className="rounded-full bg-elevated-soft px-3 py-1 text-xs font-medium text-ink-secondary border border-subtle">
                  W1..W9 = carteiras sintéticas de demonstração (Zero PII)
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
                {QUICK_SCENARIOS.map((sc) => {
                  const isApplied = activeScenario?.id === sc.id;
                  return (
                    <button
                      key={sc.id}
                      type="button"
                      onClick={() => applyQuickScenario(sc)}
                      title={advancedData ? sc.hintTechnical : sc.hintSimple}
                      className={`text-left rounded-xl border p-4 transition-all duration-200 cursor-pointer flex flex-col justify-between gap-3 min-h-[92px] ${
                        isApplied
                          ? "border-active bg-gold-soft/75 ring-1 ring-gold/25"
                          : "border-subtle bg-elevated-soft hover:border-active hover:bg-surface-solid"
                      }`}
                    >
                      <span className="text-sm font-semibold text-ink leading-snug">
                        {sc.label}
                      </span>
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${sc.badgeClass}`}
                        >
                          {advancedData ? sc.badgeTechnical : sc.badgeSimple}
                        </span>
                        {isApplied && (
                          <span className="text-xs font-semibold text-gold">
                            Aplicado
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Formulário de Transferência */}
        <section className="lg:col-span-6 vault-card rounded-2xl p-5 sm:p-6 space-y-6">
          {/* Seleção de Ativo */}
          <div className="space-y-2.5">
            <label className="block text-xs sm:text-sm font-semibold uppercase tracking-[0.1em] text-ink-secondary">
              1. Ativo Regulado (6 casas decimais)
            </label>
            <div className="grid grid-cols-3 gap-3">
              {REGULATED_TOKENS.map((t) => {
                const active = t.symbol === selectedToken;
                return (
                  <button
                    key={t.symbol}
                    type="button"
                    onClick={() => handleManualTokenChange(t.symbol)}
                    className={`rounded-xl border px-4 py-3.5 text-left transition-all duration-150 cursor-pointer min-h-[64px] ${
                      active
                        ? "border-active bg-gold-soft ring-1 ring-gold/25"
                        : "border-subtle bg-elevated-soft hover:border-strong hover:bg-surface-solid"
                    }`}
                  >
                    <div
                      className={`text-base font-bold font-mono ${
                        active ? "text-gold" : "text-ink"
                      }`}
                    >
                      {t.symbol}
                    </div>
                    <div className="text-xs text-ink-secondary truncate mt-0.5">
                      {t.name.split(" ")[0]}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Métricas do Ativo / Saldo */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
            <div className="vault-card-elevated rounded-xl p-4">
              <div className="text-xs text-ink-secondary">Saldo disponível</div>
              <div className="mt-1 font-mono text-base font-semibold text-ink">
                {formatTokenAmount(senderBalance)} {selectedToken}
              </div>
            </div>
            <div className="vault-card-elevated rounded-xl p-4">
              <div className="text-xs text-ink-secondary">Em custódia (Escrow)</div>
              <div className="mt-1 font-mono text-base font-semibold text-ink">
                {formatTokenAmount(senderEscrowed)} {selectedToken}
              </div>
            </div>
            <div className="vault-card-elevated rounded-xl p-4">
              <div className="text-xs text-ink-secondary">
                Teto ({formatBpsPercentPtBr(maxConcentrationBps ?? 2000)})
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-ink">
                {formatTokenAmount(concentrationCap)} {selectedToken}
              </div>
            </div>
          </div>

          {/* Remetente */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs sm:text-sm font-semibold uppercase tracking-[0.1em] text-ink-secondary">
                2. Remetente{advancedData ? " (From)" : ""}
              </label>
              {advancedData ? (
                <span className="text-xs font-mono text-ink-muted">
                  {activeSenderAddress
                    ? shortenAddress(activeSenderAddress)
                    : "Não selecionado"}
                </span>
              ) : (
                activeSenderMeta && (
                  <span className="text-xs font-medium text-ink-muted">
                    {formatPersonaRole(activeSenderMeta.role, false)}
                  </span>
                )
              )}
            </div>

            {executionMode === "wallet" ? (
              <div className="vault-card-elevated rounded-xl px-4 py-3 text-sm text-ink-secondary">
                {connectedAddress ? (
                  <span>
                    Sincronizado com sua carteira conectada
                    {advancedData ? (
                      <>
                        :{" "}
                        <strong className="font-mono text-ink">
                          {connectedAddress}
                        </strong>
                      </>
                    ) : (
                      "."
                    )}
                  </span>
                ) : (
                  <span className="text-warning-text">
                    Conecte a MetaMask nas configurações ou altere para Modo Sandbox / Somente Leitura.
                  </span>
                )}
              </div>
            ) : (
              <div className="space-y-2.5">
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
                    handleManualSenderChange(next);
                  }}
                  className="vault-select w-full min-h-[46px] rounded-xl px-4 py-2.5 text-sm sm:text-base font-medium"
                >
                  {isSandboxAdminSender && (
                    <option value="" disabled>
                      Perfil Admin (somente compliance/auditoria) — selecione W1..W9 para transferir
                    </option>
                  )}
                  {DEMO_WALLET_IDS.map((id) => {
                    const meta = DEMO_PERSONA_CATALOG.find((p) => p.id === id);
                    const addr = demoWallets?.[id];
                    return (
                      <option key={id} value={id}>
                        {advancedData
                          ? `${meta?.shortName ?? id} — ${addr ? shortenAddress(addr) : "—"}`
                          : meta?.shortName ?? id}
                      </option>
                    );
                  })}
                  {executionMode === "readonly" && deployment.deployer && (
                    <option value="ADMIN">
                      {advancedData
                        ? `Admin / Tesouraria (Deployer) — ${shortenAddress(deployment.deployer)}`
                        : "Tesouraria / Admin"}
                    </option>
                  )}
                </select>

                {isSandboxAdminSender && (
                  <div className="rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-xs sm:text-sm text-warning-text flex flex-wrap items-center justify-between gap-2.5">
                    <span>
                      O perfil <strong>Admin</strong> é reservado para o Simulador de Compliance e registro de auditoria
                      {advancedData && (
                        <>
                          {" "}
                          (<code className="font-mono">auditTransferAttempt</code>)
                        </>
                      )}
                      . Troque para <strong>W1..W9</strong> para enviar transferências.
                    </span>
                    <button
                      type="button"
                      onClick={() => handleManualSenderChange("W1")}
                      className="vault-btn-warning rounded-lg px-3.5 py-2 text-xs sm:text-sm font-semibold shrink-0 cursor-pointer"
                    >
                      Trocar para W1
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Destinatário */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs sm:text-sm font-semibold uppercase tracking-[0.1em] text-ink-secondary">
                3. Destinatário{advancedData ? " (To)" : ""}
              </label>
              {validRecipientAddress && (
                <span className="text-xs sm:text-sm text-ink-secondary">
                  Saldo destino:{" "}
                  <strong className="font-mono text-ink">
                    {formatTokenAmount(recipientBalance)} {selectedToken}
                  </strong>
                </span>
              )}
            </div>

            {demoWallets && (
              <div className="flex flex-wrap gap-2">
                {DEMO_WALLET_IDS.map((id) => {
                  const addr = demoWallets[id];
                  const meta = DEMO_PERSONA_CATALOG.find((p) => p.id === id);
                  const isSelected =
                    addr &&
                    recipientInput.trim().toLowerCase() === addr.toLowerCase();
                  return (
                    <button
                      key={id}
                      type="button"
                      title={meta ? `${meta.shortName} — ${formatPersonaRole(meta.role, advancedData)}` : id}
                      onClick={() => {
                        if (addr) {
                          handleManualRecipientChange(addr);
                          setShowCustomRecipientInput(false);
                        }
                      }}
                      className={`rounded-lg border px-3.5 py-2 min-h-[38px] text-sm font-mono font-semibold transition-all duration-150 cursor-pointer ${
                        isSelected
                          ? "vault-btn-gold shadow-xs"
                          : "border-subtle bg-elevated-soft text-ink-secondary hover:text-ink hover:border-strong"
                      }`}
                    >
                      {id}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Em modo padrão (sem Dados Avançados), exibe cartão legível do destinatário + opção de endereço personalizado */}
            {!advancedData && !showCustomRecipientInput ? (
              <div className="vault-card-elevated rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-ink">
                    {selectedRecipientMeta
                      ? selectedRecipientMeta.shortName
                      : validRecipientAddress
                        ? "Endereço externo selecionado"
                        : "Selecione uma carteira acima"}
                  </div>
                  {selectedRecipientMeta && (
                    <div className="text-xs text-ink-secondary mt-0.5">
                      {formatPersonaRole(selectedRecipientMeta.role, false)}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setShowCustomRecipientInput(true)}
                  className="text-xs font-semibold text-gold hover:text-gold-hover underline underline-offset-2 cursor-pointer shrink-0"
                >
                  Digitar endereço personalizado
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  type="text"
                  value={recipientInput}
                  onChange={(e) => handleManualRecipientChange(e.target.value)}
                  placeholder="0x... ou clique em um chip W1..W9"
                  className="vault-input w-full min-h-[46px] rounded-xl px-4 py-2.5 font-mono text-sm"
                />
                {!advancedData && (
                  <button
                    type="button"
                    onClick={() => setShowCustomRecipientInput(false)}
                    className="text-xs font-semibold text-ink-secondary hover:text-ink underline cursor-pointer"
                  >
                    Ocultar campo de endereço manual
                  </button>
                )}
              </div>
            )}

            {recipientInput.trim() && !validRecipientAddress && (
              <p className="text-xs sm:text-sm text-danger-text">
                Informe um endereço EVM válido (42 caracteres iniciando com 0x).
              </p>
            )}
          </div>

          {/* Valor */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label className="text-xs sm:text-sm font-semibold uppercase tracking-[0.1em] text-ink-secondary">
                4. Quantidade ({selectedToken})
              </label>
              <span className="text-xs text-ink-muted">
                Use vírgula para decimais (até 0,000001 {selectedToken})
              </span>
            </div>
            <div className="relative">
              <input
                type="text"
                inputMode="decimal"
                value={amountInput}
                onChange={(e) => handleManualAmountChange(e.target.value)}
                placeholder="Ex.: 10 ou 320,000001"
                className="vault-input w-full min-h-[48px] rounded-xl px-4 py-3 pr-20 font-mono text-base font-semibold"
              />
              <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 font-mono text-sm font-bold text-gold">
                {selectedToken}
              </span>
            </div>
            {parsedAmount === null && (
              <p className="text-xs sm:text-sm text-danger-text">
                Valor inválido. Utilize números positivos com no máximo 6 casas decimais (ex.: 320,000001).
              </p>
            )}
          </div>
        </section>

        {/* Diagnóstico Acionável em Tempo Real */}
        <section className="lg:col-span-6 space-y-5">
          <div className="vault-card rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
                  Diagnóstico Pré-Voo de Compliance
                </h2>
                <p className="text-sm text-ink-secondary mt-0.5">
                  {advancedData ? (
                    <>
                      Consulta em tempo real a{" "}
                      <code className="font-mono text-ink">
                        ComplianceEngine.simulateTransfer()
                      </code>
                    </>
                  ) : (
                    "Validação automática de elegibilidade, jurisdição, carência e concentração"
                  )}
                </p>
              </div>
              {isSimulating && (
                <span className="rounded-full bg-gold-soft border border-gold-border px-3 py-1 text-xs font-semibold text-gold animate-pulse shrink-0">
                  Verificando…
                </span>
              )}
            </div>

            {!activeSenderAddress ||
            !validRecipientAddress ||
            parsedAmount === null ? (
              <div className="rounded-xl border border-dashed border-strong bg-elevated-soft p-6 text-sm text-ink-secondary text-center">
                Selecione remetente, destinatário válido e quantidade para visualizar o diagnóstico de compliance em tempo real.
              </div>
            ) : !translatedDiagnosis ? (
              <div className="vault-card-elevated rounded-xl p-6 text-sm text-ink-secondary text-center">
                Consultando regras de compliance na rede…
              </div>
            ) : translatedDiagnosis.allowed ? (
              /* BANNER VERDE — APROVADO */
              <div className="rounded-2xl border border-success-border bg-success-soft p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <span className="vault-btn-success inline-flex h-7 w-7 items-center justify-center rounded-full text-sm font-bold shrink-0">
                      ✓
                    </span>
                    <span className="text-base font-bold text-ink">
                      {translatedDiagnosis.primary.titlePtBr}
                    </span>
                  </div>
                  <span className="font-mono text-xs font-semibold text-success-text bg-surface-solid/80 border border-success-border px-2.5 py-1 rounded-md">
                    {advancedData ? "mask: 0x0000" : "Elegível"}
                  </span>
                </div>

                <p className="text-sm text-ink-secondary leading-relaxed">
                  {translatedDiagnosis.primary.messagePtBr}
                </p>

                {senderBalance !== undefined && parsedAmount > senderBalance && (
                  <div className="rounded-xl border border-warning-border bg-warning-soft px-4 py-3 text-sm text-warning-text">
                    <strong>Atenção de saldo:</strong> a transferência passa nas regras de compliance, mas o saldo disponível ({formatTokenAmount(senderBalance)} {selectedToken}) é inferior ao valor solicitado ({formatTokenAmount(parsedAmount)} {selectedToken}).
                  </div>
                )}

                <div className="pt-1 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={!canWriteTransfer || busyAction !== null}
                    onClick={() => handleExecuteTransfer(false)}
                    title={
                      isSandboxAdminSender
                        ? "Selecione uma persona W1..W9 para assinar transferências no Modo Sandbox."
                        : undefined
                    }
                    className="vault-btn-success min-h-[46px] rounded-xl px-5 py-3 text-sm sm:text-base font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyAction === "transfer"
                      ? "Executando na rede…"
                      : `Executar Transferência (${formatTokenAmount(parsedAmount)} ${selectedToken})`}
                  </button>

                  {!canWrite && (
                    <span className="text-xs sm:text-sm text-success-text">
                      Ative o Modo Sandbox ou conecte sua carteira para enviar.
                    </span>
                  )}
                  {isSandboxAdminSender && (
                    <span className="text-xs sm:text-sm text-warning-text">
                      Troque o perfil de Admin para W1..W9 para enviar transferências.
                    </span>
                  )}
                </div>
              </div>
            ) : (
              /* BANNER VERMELHO — BLOQUEADO (COM CHECKLIST MULTI-FALHA) */
              <div className="rounded-2xl border border-danger-border bg-danger-soft p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <span className="vault-btn-danger inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm font-bold mt-0.5">
                      !
                    </span>
                    <div>
                      <div className="text-base font-bold text-ink">
                        Transferência bloqueada: {translatedDiagnosis.primary.titlePtBr}
                      </div>
                      <p className="text-sm text-ink-secondary mt-1 leading-relaxed">
                        {translatedDiagnosis.primary.messagePtBr}
                      </p>
                    </div>
                  </div>
                  <div className="text-xs text-right shrink-0">
                    <div className="rounded-md bg-surface-solid/85 border border-danger-border px-2.5 py-1 font-bold text-danger-text font-mono">
                      {advancedData
                        ? `mask: ${translatedDiagnosis.failureMaskHex}`
                        : "Bloqueada"}
                    </div>
                    <div className="text-danger-text font-semibold mt-1">
                      {translatedDiagnosis.failures.length}{" "}
                      {translatedDiagnosis.failures.length === 1
                        ? "pendência"
                        : "pendências simultâneas"}
                    </div>
                  </div>
                </div>

                {/* Checklist Completo de Falhas Simultâneas */}
                <div className="space-y-3">
                  {translatedDiagnosis.failures.map((item, idx) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-subtle bg-surface-solid/90 p-4 text-sm space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {idx + 1}. {item.titlePtBr}
                        </span>
                        {advancedData ? (
                          <span className="font-mono text-xs text-danger-text bg-danger-soft px-2.5 py-0.5 rounded-md border border-danger-border">
                            {item.id} · {item.bitHex}
                          </span>
                        ) : (
                          <span className="text-xs font-medium text-danger-text bg-danger-soft px-2.5 py-0.5 rounded-md border border-danger-border">
                            {item.ruleName}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-ink-secondary leading-relaxed">
                        {item.messagePtBr}
                      </p>
                      <p className="text-sm font-medium text-ink">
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
                      handleManualAmountChange(
                        formatTokenInput(maxAllowedToSuggest),
                      )
                    }
                    className="w-full min-h-[44px] rounded-xl border border-gold-border bg-gold-soft px-4 py-3 text-sm font-semibold text-gold hover:border-active transition-colors cursor-pointer"
                  >
                    Ajustar valor para {formatTokenAmount(maxAllowedToSuggest)}{" "}
                    {selectedToken} (máximo permitido hoje)
                  </button>
                )}

                {/* Botões de Prova de Burla e Registro em Auditoria */}
                <div className="pt-3 border-t border-danger-border flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={!canWriteTransfer || busyAction !== null}
                    onClick={() => handleExecuteTransfer(true)}
                    className="vault-btn-danger min-h-[44px] rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                    title={
                      isSandboxAdminSender
                        ? "Troque o perfil de Admin para W1..W9 para enviar o Teste de Burla."
                        : advancedData
                          ? "Envia transfer() com gas explícito (150.000) contornando eth_estimateGas para provar revert on-chain (status = 0)."
                          : "Envia a tentativa diretamente à rede para comprovar que o bloqueio ocorre no contrato inteligente."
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
                    className="vault-btn-secondary min-h-[44px] rounded-xl px-5 py-3 text-sm font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyAction === "audit"
                      ? "Registrando auditoria…"
                      : "Registrar bloqueio na trilha de auditoria"}
                  </button>
                </div>

                {!canWrite && (
                  <p className="text-xs sm:text-sm text-danger-text">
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
