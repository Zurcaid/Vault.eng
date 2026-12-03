"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  encodeFunctionData,
  isAddress,
  keccak256,
  stringToHex,
  zeroHash,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import { formatBpsPercentPtBr, formatJurisdictionLabel } from "@rwa/shared";
import {
  ComplianceEngineAbi,
  IdentityRegistryAbi,
  ProtocolTimelockAbi,
  RegulatedTokenAbi,
  ReserveAttestationAbi,
  SecondaryMarketAbi,
} from "@/abi";
import type { SupportedChainId } from "@/config/chains";
import {
  getContractsForChain,
  getExplorerTxUrl,
  isCoreProtocolDeployed,
} from "@/config/contracts";
import { decodeProtocolError } from "@/lib/errorDecoder";
import { shortenAddress, shortenHash } from "@/lib/format";
import {
  REGULATED_TOKENS,
  callSandboxExecute,
  type ExecutionMode,
  type RegulatedTokenSymbol,
  type ScheduledGovernanceOpPayload,
} from "@/lib/protocol";
import { useAdvancedData } from "../PreferencesProvider";
import { ActionFeedbackCard, type ActionFeedbackState } from "./types";

interface GovernanceConfigPanelProps {
  chainId: SupportedChainId;
  executionMode: ExecutionMode;
  sandboxEnabledForChain: boolean;
  connectedAddress?: Address;
  walletChainId?: number;
  refreshNonce: number;
  onRefreshGlobal: () => void;
}

const ISO_PRESETS: readonly { code: number; label: string }[] = [
  { code: 76, label: "Brasil (76)" },
  { code: 620, label: "Portugal (620)" },
  { code: 276, label: "Alemanha (276)" },
  { code: 840, label: "EUA (840)" },
  { code: 826, label: "Reino Unido (826)" },
  { code: 756, label: "Suíça (756)" },
  { code: 999, label: "Restrita (999)" },
];

const MARKET_PAIRS: readonly {
  id: string;
  base: RegulatedTokenSymbol;
  quote: RegulatedTokenSymbol;
}[] = [
  { id: "EURt/USDt", base: "EURt", quote: "USDt" },
  { id: "GBPt/USDt", base: "GBPt", quote: "USDt" },
  { id: "EURt/GBPt", base: "EURt", quote: "GBPt" },
];

export function GovernanceConfigPanel({
  chainId,
  executionMode,
  sandboxEnabledForChain,
  connectedAddress,
  walletChainId,
  refreshNonce,
  onRefreshGlobal,
}: GovernanceConfigPanelProps) {
  const { advancedData } = useAdvancedData();
  const isDeployed = isCoreProtocolDeployed(chainId);
  const contracts = getContractsForChain(chainId);
  const publicClient = usePublicClient({ chainId });
  const { writeContractAsync } = useWriteContract();

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedbackState | null>(null);
  const [pendingOps, setPendingOps] = useState<ScheduledGovernanceOpPayload[]>([]);
  const [nowSec, setNowSec] = useState<number>(() => Math.floor(Date.now() / 1000));

  // Form states
  const [concPctInput, setConcPctInput] = useState("20");
  const [concReasonInput, setConcReasonInput] = useState("POLICY_CONCENTRATION_UPDATE");
  const [sellerFeePctInput, setSellerFeePctInput] = useState("0.20");
  const [buyerFeePctInput, setBuyerFeePctInput] = useState("0.20");
  const [primaryFeePctInput, setPrimaryFeePctInput] = useState("1.00");

  // Jurisdiction manager state
  const [isoCodeInput, setIsoCodeInput] = useState("840");

  // Custom wallet onboarding state
  const [customWalletInput, setCustomWalletInput] = useState("");
  const [customJurInput, setCustomJurInput] = useState("76");
  const [customKycDaysInput, setCustomKycDaysInput] = useState("365");
  const [customLockupHoursInput, setCustomLockupHoursInput] = useState("0");

  useEffect(() => {
    setFeedback(null);
    setPendingOps([]);
  }, [chainId, executionMode]);

  useEffect(() => {
    if (pendingOps.length === 0) return;
    const timer = setInterval(() => {
      setNowSec(Math.floor(Date.now() / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [pendingOps.length]);

  const parsedIsoCode = (() => {
    const n = Number(isoCodeInput);
    return Number.isInteger(n) && n >= 1 && n <= 999 ? n : null;
  })();

  const configQuery = useQuery({
    queryKey: [
      "governance-no-code-config",
      chainId,
      parsedIsoCode ?? 0,
      refreshNonce,
    ],
    enabled: Boolean(
      isDeployed &&
        publicClient &&
        contracts.complianceEngine &&
        contracts.secondaryMarket &&
        contracts.identityRegistry &&
        contracts.eurt &&
        contracts.usdt &&
        contracts.gbpt,
    ),
    refetchInterval: 15_000,
    queryFn: async () => {
      if (
        !publicClient ||
        !contracts.complianceEngine ||
        !contracts.secondaryMarket ||
        !contracts.identityRegistry ||
        !contracts.eurt ||
        !contracts.usdt ||
        !contracts.gbpt
      ) {
        return null;
      }

      const [
        maxConcentrationBps,
        enforceConcentrationOnMint,
        feeConfig,
        eurtPaused,
        usdtPaused,
        gbptPaused,
        pairEurtUsdt,
        pairGbptUsdt,
        pairEurtGbpt,
        minDelay,
        isoAllowed,
        autoPauseEurt,
        autoPauseUsdt,
        autoPauseGbpt,
      ] = await Promise.all([
        publicClient.readContract({
          address: contracts.complianceEngine,
          abi: ComplianceEngineAbi,
          functionName: "maxConcentrationBps",
        }),
        publicClient.readContract({
          address: contracts.complianceEngine,
          abi: ComplianceEngineAbi,
          functionName: "enforceConcentrationOnMint",
        }),
        publicClient.readContract({
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "getFeeConfig",
        }),
        publicClient.readContract({
          address: contracts.eurt,
          abi: RegulatedTokenAbi,
          functionName: "paused",
        }),
        publicClient.readContract({
          address: contracts.usdt,
          abi: RegulatedTokenAbi,
          functionName: "paused",
        }),
        publicClient.readContract({
          address: contracts.gbpt,
          abi: RegulatedTokenAbi,
          functionName: "paused",
        }),
        publicClient.readContract({
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "isPairAllowed",
          args: [contracts.eurt, contracts.usdt],
        }),
        publicClient.readContract({
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "isPairAllowed",
          args: [contracts.gbpt, contracts.usdt],
        }),
        publicClient.readContract({
          address: contracts.secondaryMarket,
          abi: SecondaryMarketAbi,
          functionName: "isPairAllowed",
          args: [contracts.eurt, contracts.gbpt],
        }),
        contracts.protocolTimelock
          ? publicClient.readContract({
              address: contracts.protocolTimelock,
              abi: ProtocolTimelockAbi,
              functionName: "getMinDelay",
            })
          : Promise.resolve(0n),
        parsedIsoCode !== null
          ? publicClient.readContract({
              address: contracts.identityRegistry,
              abi: IdentityRegistryAbi,
              functionName: "isJurisdictionAllowed",
              args: [parsedIsoCode],
            })
          : Promise.resolve(false),
        contracts.reserveAttestation
          ? publicClient.readContract({
              address: contracts.reserveAttestation,
              abi: ReserveAttestationAbi,
              functionName: "autoPauseEnabled",
              args: [contracts.eurt],
            })
          : Promise.resolve(false),
        contracts.reserveAttestation
          ? publicClient.readContract({
              address: contracts.reserveAttestation,
              abi: ReserveAttestationAbi,
              functionName: "autoPauseEnabled",
              args: [contracts.usdt],
            })
          : Promise.resolve(false),
        contracts.reserveAttestation
          ? publicClient.readContract({
              address: contracts.reserveAttestation,
              abi: ReserveAttestationAbi,
              functionName: "autoPauseEnabled",
              args: [contracts.gbpt],
            })
          : Promise.resolve(false),
      ]);

      return {
        maxConcentrationBps: Number(maxConcentrationBps),
        enforceConcentrationOnMint: Boolean(enforceConcentrationOnMint),
        sellerFeeBps: Number(feeConfig[0]),
        buyerFeeBps: Number(feeConfig[1]),
        primaryFeeBps: Number(feeConfig[2]),
        feeCollector: feeConfig[3] as Address,
        pausedByToken: {
          EURt: Boolean(eurtPaused),
          USDt: Boolean(usdtPaused),
          GBPt: Boolean(gbptPaused),
        } as Record<RegulatedTokenSymbol, boolean>,
        autoPauseByToken: {
          EURt: Boolean(autoPauseEurt),
          USDt: Boolean(autoPauseUsdt),
          GBPt: Boolean(autoPauseGbpt),
        } as Record<RegulatedTokenSymbol, boolean>,
        pairAllowed: {
          "EURt/USDt": Boolean(pairEurtUsdt),
          "GBPt/USDt": Boolean(pairGbptUsdt),
          "EURt/GBPt": Boolean(pairEurtGbpt),
        } as Record<string, boolean>,
        minDelaySec: Number(minDelay),
        isoAllowed: Boolean(isoAllowed),
      };
    },
  });

  // Sincroniza inputs iniciais com valores reais da blockchain
  useEffect(() => {
    if (!configQuery.data) return;
    setConcPctInput((configQuery.data.maxConcentrationBps / 100).toString());
    setSellerFeePctInput((configQuery.data.sellerFeeBps / 100).toFixed(2));
    setBuyerFeePctInput((configQuery.data.buyerFeeBps / 100).toFixed(2));
    setPrimaryFeePctInput((configQuery.data.primaryFeeBps / 100).toFixed(2));
  }, [
    configQuery.data?.maxConcentrationBps,
    configQuery.data?.sellerFeeBps,
    configQuery.data?.buyerFeeBps,
    configQuery.data?.primaryFeeBps,
  ]);

  const canWrite =
    (executionMode === "sandbox" && sandboxEnabledForChain) ||
    (executionMode === "wallet" &&
      Boolean(connectedAddress) &&
      walletChainId === chainId);

  const scheduleViaTimelock = async (params: {
    key: string;
    sandboxBody: Record<string, unknown>;
    target: Address;
    data: Hex;
    summary: string;
    token?: RegulatedTokenSymbol;
  }) => {
    setBusyKey(params.key);
    setFeedback(null);
    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          chainId,
          action: "scheduleGovernanceOp",
          ...params.sandboxBody,
        });
        if (res.ok && res.governanceOp) {
          setPendingOps((prev) => [
            res.governanceOp!,
            ...prev.filter((op) => op.operationId !== res.governanceOp!.operationId),
          ]);
          setNowSec(Math.floor(Date.now() / 1000));
        }
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? "Alteração agendada no Timelock!"
            : "Falha ao agendar governança",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (executionMode === "wallet" && publicClient && contracts.protocolTimelock) {
        const minDelay = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getMinDelay",
        });
        const salt = keccak256(
          stringToHex(`VAULT_WALLET_GOV_${Date.now()}_${Math.random()}`),
        );
        const operationId = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "hashOperation",
          args: [params.target, 0n, params.data, zeroHash, salt],
        });
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "schedule",
          args: [params.target, 0n, params.data, zeroHash, salt, minDelay],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        const readyTs = await publicClient.readContract({
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "getTimestamp",
          args: [operationId],
        });
        const op: ScheduledGovernanceOpPayload = {
          operationId,
          target: params.target,
          data: params.data,
          salt,
          minDelay: Number(minDelay),
          readyAt: Number(readyTs),
          summary: params.summary,
          token: params.token,
          scheduleTxHash: txHash,
        };
        setPendingOps((prev) => [op, ...prev]);
        setNowSec(Math.floor(Date.now() / 1000));
        setFeedback({
          kind: "success",
          title: "Alteração agendada no Timelock!",
          message: `${params.summary} agendada com delay de ${minDelay.toString()}s.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      onRefreshGlobal();
      await configQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err);
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const executeTimelockOp = async (op: ScheduledGovernanceOpPayload) => {
    const key = `exec-${op.operationId}`;
    setBusyKey(key);
    setFeedback(null);
    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          chainId,
          action: "executeGovernanceOp",
          target: op.target,
          data: op.data,
          salt: op.salt,
          summary: op.summary,
        });
        if (res.ok) {
          setPendingOps((prev) =>
            prev.filter((item) => item.operationId !== op.operationId),
          );
        }
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? "Governança executada on-chain!"
            : "Ainda não foi possível executar",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (executionMode === "wallet" && publicClient && contracts.protocolTimelock) {
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.protocolTimelock,
          abi: ProtocolTimelockAbi,
          functionName: "execute",
          args: [op.target, 0n, op.data, zeroHash, op.salt],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setPendingOps((prev) =>
          prev.filter((item) => item.operationId !== op.operationId),
        );
        setFeedback({
          kind: "success",
          title: "Governança executada on-chain!",
          message: `Operação confirmada: ${op.summary}.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      onRefreshGlobal();
      await configQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err);
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleEmergencyPause = async (symbol: RegulatedTokenSymbol) => {
    const tokenAddr =
      symbol === "EURt"
        ? contracts.eurt
        : symbol === "USDt"
          ? contracts.usdt
          : contracts.gbpt;
    if (!tokenAddr) return;

    setBusyKey(`pause-${symbol}`);
    setFeedback(null);
    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          chainId,
          action: "togglePause",
          token: symbol,
          paused: true,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok ? `${symbol} pausado imediatamente!` : "Falha ao pausar",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (executionMode === "wallet" && publicClient) {
        const txHash = await writeContractAsync({
          chainId,
          address: tokenAddr,
          abi: RegulatedTokenAbi,
          functionName: "pause",
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: `${symbol} pausado imediatamente!`,
          message: `Pausa emergencial de ${symbol} confirmada via PAUSER_ROLE.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      onRefreshGlobal();
      await configQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err);
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleJurisdictionToggle = async (allowed: boolean) => {
    if (parsedIsoCode === null || !contracts.identityRegistry) return;
    setBusyKey(`jur-${parsedIsoCode}-${allowed ? "allow" : "block"}`);
    setFeedback(null);
    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          chainId,
          action: "setJurisdictionAllowed",
          jurisdiction: parsedIsoCode,
          allowed,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? `Jurisdição ISO ${parsedIsoCode} atualizada!`
            : "Falha ao alterar jurisdição",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (executionMode === "wallet" && publicClient) {
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.identityRegistry,
          abi: IdentityRegistryAbi,
          functionName: "setJurisdictionAllowed",
          args: [parsedIsoCode, allowed],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: `Jurisdição ISO ${parsedIsoCode} atualizada!`,
          message: `Política global alterada para ${allowed ? "PERMITIDA" : "BLOQUEADA"}.`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      onRefreshGlobal();
      await configQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err);
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleUpsertCustomWallet = async () => {
    const trimmed = customWalletInput.trim();
    if (!isAddress(trimmed)) {
      setFeedback({
        kind: "error",
        title: "Endereço EVM inválido",
        message: "Informe um endereço de carteira EVM válido iniciando com 0x (42 caracteres).",
      });
      return;
    }
    const jur = Number(customJurInput);
    const kycDays = Number(customKycDaysInput);
    const lockupHours = Number(customLockupHoursInput);

    if (!Number.isInteger(jur) || jur < 1 || jur > 999) {
      setFeedback({
        kind: "error",
        title: "Código ISO inválido",
        message: "Informe um código numérico ISO entre 1 e 999 (ex.: 76 Brasil, 620 Portugal, 840 EUA).",
      });
      return;
    }
    if (!Number.isInteger(kycDays) || kycDays < 1 || kycDays > 730) {
      setFeedback({
        kind: "error",
        title: "Validade KYC inválida",
        message: "Informe uma validade entre 1 e 730 dias.",
      });
      return;
    }
    if (!Number.isFinite(lockupHours) || lockupHours < 0 || lockupHours > 720) {
      setFeedback({
        kind: "error",
        title: "Carência inválida",
        message: "Informe uma carência entre 0 e 720 horas (30 dias).",
      });
      return;
    }

    const lockupSeconds = Math.round(lockupHours * 3600);
    setBusyKey("upsert-custom-wallet");
    setFeedback(null);
    try {
      if (executionMode === "sandbox") {
        const res = await callSandboxExecute({
          chainId,
          action: "upsertIdentity",
          wallet: trimmed,
          jurisdiction: jur,
          kycDays,
          lockupSeconds,
        });
        setFeedback({
          kind: res.ok ? "success" : "error",
          title: res.ok
            ? "Carteira cadastrada/atualizada!"
            : "Falha ao cadastrar carteira",
          message: res.message,
          txHash: res.txHash,
          explorerUrl: res.explorerUrl,
          decodedError: res.decodedError,
          errorName: res.errorName,
        });
      } else if (executionMode === "wallet" && publicClient && contracts.identityRegistry) {
        const block = await publicClient.getBlock({ blockTag: "latest" });
        const now = block.timestamp;
        const lockupUntil = lockupSeconds > 0 ? now + BigInt(lockupSeconds) : 0n;
        const kycExpiresAt = now + BigInt(kycDays) * 86_400n;
        const txHash = await writeContractAsync({
          chainId,
          address: contracts.identityRegistry,
          abi: IdentityRegistryAbi,
          functionName: "setIdentity",
          args: [trimmed as Address, jur, lockupUntil, kycExpiresAt],
        });
        await publicClient.waitForTransactionReceipt({ hash: txHash });
        setFeedback({
          kind: "success",
          title: "Carteira cadastrada/atualizada!",
          message: `Identidade técnica gravada no IdentityRegistry (ISO ${jur}, KYC +${kycDays}d).`,
          txHash,
          explorerUrl: getExplorerTxUrl(chainId, txHash),
        });
      }
      onRefreshGlobal();
      await configQuery.refetch();
    } catch (err) {
      const decoded = decodeProtocolError(err);
      setFeedback({
        kind: "error",
        title: decoded.translated.titlePtBr,
        message: decoded.translated.messagePtBr,
        decodedError: decoded.translated,
        errorName: decoded.errorName,
      });
    } finally {
      setBusyKey(null);
    }
  };

  if (!isDeployed) return null;

  const cfg = configQuery.data;
  const minDelaySec = cfg?.minDelaySec ?? 15;

  return (
    <section className="vault-card rounded-2xl p-5 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-serif text-xl sm:text-2xl font-semibold tracking-tight text-ink">
              Configuração de Regras pelo Gestor (Sem Programar)
            </h2>
            <span className="inline-flex items-center rounded-full bg-gold-soft px-3 py-0.5 text-xs font-semibold text-gold border border-gold-border">
              {advancedData
                ? `ProtocolTimelock · Delay ${minDelaySec}s`
                : `Governança Protegida · Espera ${minDelaySec}s`}
            </span>
          </div>
          <p className="text-sm text-ink-secondary mt-1.5 leading-relaxed max-w-4xl">
            {advancedData ? (
              <>
                Ajuste parâmetros on-chain sem alterar código Solidity. Regras de{" "}
                <code className="font-mono text-ink">IdentityRegistry</code> são
                assinadas por <code className="font-mono text-ink">COMPLIANCE_ROLE</code>;
                pausa emergencial é imediata via{" "}
                <code className="font-mono text-ink">PAUSER_ROLE</code>; mudanças
                estruturais e <code className="font-mono text-ink">unpause()</code>{" "}
                seguem o ciclo{" "}
                <code className="font-mono text-ink">schedule → aguardar {minDelaySec}s → execute</code>{" "}
                no <code className="font-mono text-ink">ProtocolTimelock</code>.
              </>
            ) : (
              `Configure limites de concentração, taxas do mercado secundário, pares permitidos, pausa emergencial, auto-pausa de lastro, jurisdições e novas carteiras diretamente pela interface. Alterações estruturais passam por uma janela de segurança de ${minDelaySec}s antes de entrar em vigor.`
            )}
          </p>
        </div>

        <button
          type="button"
          onClick={() => configQuery.refetch()}
          className="vault-btn-secondary min-h-[40px] rounded-xl px-4 py-2 text-xs sm:text-sm font-semibold cursor-pointer shrink-0"
        >
          {configQuery.isFetching ? "Lendo parâmetros…" : "Recarregar Parâmetros"}
        </button>
      </div>

      {feedback && (
        <ActionFeedbackCard
          feedback={feedback}
          chainId={chainId}
          onDismiss={() => setFeedback(null)}
        />
      )}

      {/* Fila de Operações Agendadas no ProtocolTimelock */}
      {pendingOps.length > 0 && (
        <div className="rounded-xl border border-gold-border bg-gold-soft/50 p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-gold uppercase tracking-[0.06em]">
              Operações Agendadas no Timelock ({pendingOps.length})
            </h3>
            <span className="text-xs text-ink-secondary">
              Etapa 2/2 — Execute após a contagem regressiva
            </span>
          </div>

          <div className="space-y-2.5">
            {pendingOps.map((op) => {
              const remaining = Math.max(0, op.readyAt - nowSec);
              const ready = remaining === 0;
              return (
                <div
                  key={op.operationId}
                  className="vault-card-elevated rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-ink">
                      {op.summary}
                    </div>
                    <div className="text-xs text-ink-secondary flex flex-wrap items-center gap-2">
                      <span>
                        Status:{" "}
                        <strong
                          className={
                            ready ? "text-success-text" : "text-warning-text"
                          }
                        >
                          {ready
                            ? "Pronto para executar"
                            : `Aguarde ${remaining}s`}
                        </strong>
                      </span>
                      {advancedData && (
                        <span className="font-mono text-ink-muted">
                          opId: {shortenHash(op.operationId)} · alvo:{" "}
                          {shortenAddress(op.target)}
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!canWrite || !ready || busyKey !== null}
                    onClick={() => executeTimelockOp(op)}
                    className={`min-h-[38px] rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer ${
                      ready ? "vault-btn-success" : "vault-btn-secondary"
                    }`}
                  >
                    {busyKey === `exec-${op.operationId}`
                      ? "Executando…"
                      : ready
                        ? "Executar no Timelock"
                        : `Aguardando (${remaining}s)`}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Grade 2 colunas de módulos configuráveis */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 1. Pausa Emergencial (Imediata) e Retomada (Timelock) — 3 Moedas */}
        <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-ink">
              1. Pausa Emergencial &amp; Retomada (EURt · USDt · GBPt)
            </h3>
            <p className="text-xs text-ink-secondary mt-1">
              {advancedData
                ? "pause() é imediato via PAUSER_ROLE; unpause() exige agendamento e execução via ProtocolTimelock."
                : "Pausar bloqueia movimentações imediatamente em caso de incidente; retomar exige confirmação com atraso de segurança."}
            </p>
          </div>

          <div className="space-y-2.5">
            {REGULATED_TOKENS.map((t) => {
              const isPaused = cfg?.pausedByToken[t.symbol] ?? false;
              const tokenAddr = contracts[t.contractKey];
              return (
                <div
                  key={t.symbol}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated-soft/60 px-3.5 py-2.5"
                >
                  <div className="flex items-center gap-2.5 text-sm">
                    <span className="font-mono font-bold text-ink">
                      {t.symbol}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                        isPaused
                          ? "bg-danger-soft text-danger-text border-danger-border"
                          : "bg-success-soft text-success-text border-success-border"
                      }`}
                    >
                      {isPaused ? "PAUSADO" : "ATIVO"}
                    </span>
                  </div>

                  {!isPaused ? (
                    <button
                      type="button"
                      disabled={!canWrite || busyKey !== null}
                      onClick={() => handleEmergencyPause(t.symbol)}
                      className="vault-btn-danger min-h-[34px] rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                    >
                      {busyKey === `pause-${t.symbol}`
                        ? "Pausando…"
                        : `Pausar ${t.symbol} (Imediato)`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!canWrite || busyKey !== null || !tokenAddr}
                      onClick={() => {
                        if (!tokenAddr) return;
                        const data = encodeFunctionData({
                          abi: RegulatedTokenAbi,
                          functionName: "unpause",
                        });
                        return scheduleViaTimelock({
                          key: `unpause-${t.symbol}`,
                          sandboxBody: { opType: "unpause", token: t.symbol },
                          target: tokenAddr,
                          data,
                          summary: `Retomar negociação de ${t.symbol} (unpause)`,
                          token: t.symbol,
                        });
                      }}
                      className="vault-btn-success min-h-[34px] rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                    >
                      {busyKey === `unpause-${t.symbol}`
                        ? "Agendando…"
                        : `Agendar Despausa (${minDelaySec}s)`}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 2. Limite de Concentração & Regra no Mint */}
        <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-ink">
                2. Teto de Concentração ({advancedData ? "ComplianceEngine" : "Regra 4"})
              </h3>
              <p className="text-xs text-ink-secondary mt-1">
                Atual:{" "}
                <strong className="text-ink">
                  {cfg ? formatBpsPercentPtBr(cfg.maxConcentrationBps) : "—"}
                </strong>{" "}
                · Aplicar no mint:{" "}
                <strong className="text-ink">
                  {cfg?.enforceConcentrationOnMint ? "Sim" : "Não"}
                </strong>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>Novo teto (%) {executionMode === "sandbox" ? "(5% – 50%)" : "(0,01% – 100%)"}</span>
              <input
                type="number"
                step="0.5"
                min={executionMode === "sandbox" ? 5 : 0.01}
                max={executionMode === "sandbox" ? 50 : 100}
                value={concPctInput}
                onChange={(e) => setConcPctInput(e.target.value)}
                className="vault-input w-full rounded-lg px-3 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>Motivo técnico (auditoria)</span>
              <input
                type="text"
                value={concReasonInput}
                onChange={(e) => setConcReasonInput(e.target.value)}
                className="vault-input w-full rounded-lg px-3 py-2 text-sm font-mono"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={!canWrite || busyKey !== null || !contracts.complianceEngine}
              onClick={() => {
                const bps = Math.round(Number(concPctInput) * 100);
                if (!Number.isInteger(bps) || bps < 1 || bps > 10000) {
                  setFeedback({
                    kind: "error",
                    title: "Percentual inválido",
                    message: "Informe um percentual válido entre 0,01% e 100%.",
                  });
                  return;
                }
                const reason = concReasonInput.trim() || `CONCENTRATION_${bps}_BPS`;
                const data = encodeFunctionData({
                  abi: ComplianceEngineAbi,
                  functionName: "setMaxConcentrationBps",
                  args: [bps, reason],
                });
                return scheduleViaTimelock({
                  key: "conc-bps",
                  sandboxBody: { opType: "setMaxConcentrationBps", bps, reason },
                  target: contracts.complianceEngine!,
                  data,
                  summary: `Teto de concentração → ${(bps / 100).toFixed(2)}% (${bps} bps)`,
                });
              }}
              className="vault-btn-gold min-h-[38px] rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
            >
              {busyKey === "conc-bps"
                ? "Agendando…"
                : `Agendar Novo Teto (${minDelaySec}s)`}
            </button>

            <button
              type="button"
              disabled={!canWrite || busyKey !== null || !contracts.complianceEngine || !cfg}
              onClick={() => {
                if (!cfg || !contracts.complianceEngine) return;
                const nextEnforced = !cfg.enforceConcentrationOnMint;
                const data = encodeFunctionData({
                  abi: ComplianceEngineAbi,
                  functionName: "setEnforceConcentrationOnMint",
                  args: [nextEnforced],
                });
                return scheduleViaTimelock({
                  key: "conc-mint",
                  sandboxBody: {
                    opType: "setEnforceConcentrationOnMint",
                    enforced: nextEnforced,
                  },
                  target: contracts.complianceEngine,
                  data,
                  summary: `Concentração no mint → ${nextEnforced ? "Ativada" : "Desativada"}`,
                });
              }}
              className="vault-btn-secondary min-h-[38px] rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-45 cursor-pointer"
            >
              {busyKey === "conc-mint"
                ? "Agendando…"
                : cfg?.enforceConcentrationOnMint
                  ? "Desativar no Mint"
                  : "Ativar no Mint"}
            </button>
          </div>
        </div>

        {/* 3. Taxas e Pares do Mercado Secundário */}
        <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-ink">
              3. Taxas &amp; Pares do Mercado Secundário
            </h3>
            <p className="text-xs text-ink-secondary mt-1">
              Atual:{" "}
              <strong className="text-ink">
                Vendedor {cfg ? formatBpsPercentPtBr(cfg.sellerFeeBps) : "—"} · Comprador{" "}
                {cfg ? formatBpsPercentPtBr(cfg.buyerFeeBps) : "—"} · Primária{" "}
                {cfg ? formatBpsPercentPtBr(cfg.primaryFeeBps) : "—"}
              </strong>
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>Vendedor (%)</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="3"
                value={sellerFeePctInput}
                onChange={(e) => setSellerFeePctInput(e.target.value)}
                className="vault-input w-full rounded-lg px-2.5 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>Comprador (%)</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="3"
                value={buyerFeePctInput}
                onChange={(e) => setBuyerFeePctInput(e.target.value)}
                className="vault-input w-full rounded-lg px-2.5 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>Primária (%)</span>
              <input
                type="number"
                step="0.05"
                min="0"
                max="5"
                value={primaryFeePctInput}
                onChange={(e) => setPrimaryFeePctInput(e.target.value)}
                className="vault-input w-full rounded-lg px-2.5 py-2 text-sm font-mono"
              />
            </label>
          </div>

          <button
            type="button"
            disabled={!canWrite || busyKey !== null || !contracts.secondaryMarket || !cfg}
            onClick={() => {
              if (!cfg || !contracts.secondaryMarket) return;
              const sellerFeeBps = Math.round(Number(sellerFeePctInput) * 100);
              const buyerFeeBps = Math.round(Number(buyerFeePctInput) * 100);
              const primaryFeeBps = Math.round(Number(primaryFeePctInput) * 100);
              if (sellerFeeBps + buyerFeeBps > primaryFeeBps) {
                setFeedback({
                  kind: "error",
                  title: "Configuração de taxas inválida",
                  message:
                    "A soma das taxas secundárias (vendedor + comprador) não pode superar a taxa primária.",
                });
                return;
              }
              const data = encodeFunctionData({
                abi: SecondaryMarketAbi,
                functionName: "setFeeConfig",
                args: [sellerFeeBps, buyerFeeBps, primaryFeeBps, cfg.feeCollector],
              });
              return scheduleViaTimelock({
                key: "fee-config",
                sandboxBody: {
                  opType: "setFeeConfig",
                  sellerFeeBps,
                  buyerFeeBps,
                  primaryFeeBps,
                },
                target: contracts.secondaryMarket,
                data,
                summary: `Taxas → Vend ${(sellerFeeBps / 100).toFixed(2)}% / Comp ${(buyerFeeBps / 100).toFixed(2)}% / Prim ${(primaryFeeBps / 100).toFixed(2)}%`,
              });
            }}
            className="vault-btn-gold min-h-[38px] rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
          >
            {busyKey === "fee-config"
              ? "Agendando…"
              : `Agendar Taxas (${minDelaySec}s)`}
          </button>

          {/* Pares habilitados */}
          <div className="pt-2 border-t border-subtle space-y-2">
            <div className="text-xs font-semibold text-ink-secondary">
              Pares Habilitados no Mercado Secundário
            </div>
            <div className="flex flex-wrap gap-2">
              {MARKET_PAIRS.map((pair) => {
                const allowed = cfg?.pairAllowed[pair.id] ?? false;
                const baseAddr =
                  pair.base === "EURt"
                    ? contracts.eurt
                    : pair.base === "USDt"
                      ? contracts.usdt
                      : contracts.gbpt;
                const quoteAddr =
                  pair.quote === "EURt"
                    ? contracts.eurt
                    : pair.quote === "USDt"
                      ? contracts.usdt
                      : contracts.gbpt;
                return (
                  <button
                    key={pair.id}
                    type="button"
                    disabled={
                      !canWrite ||
                      busyKey !== null ||
                      !contracts.secondaryMarket ||
                      !baseAddr ||
                      !quoteAddr
                    }
                    onClick={() => {
                      if (!contracts.secondaryMarket || !baseAddr || !quoteAddr) return;
                      const nextAllowed = !allowed;
                      const data = encodeFunctionData({
                        abi: SecondaryMarketAbi,
                        functionName: "setPairAllowed",
                        args: [baseAddr, quoteAddr, nextAllowed],
                      });
                      return scheduleViaTimelock({
                        key: `pair-${pair.id}`,
                        sandboxBody: {
                          opType: "setPairAllowed",
                          baseToken: pair.base,
                          quoteToken: pair.quote,
                          allowed: nextAllowed,
                        },
                        target: contracts.secondaryMarket,
                        data,
                        summary: `Par ${pair.id} → ${nextAllowed ? "Habilitado" : "Bloqueado"}`,
                      });
                    }}
                    className={`min-h-[34px] rounded-lg px-3 py-1.5 text-xs font-semibold border disabled:opacity-45 cursor-pointer ${
                      allowed
                        ? "bg-success-soft text-success-text border-success-border"
                        : "bg-elevated text-ink-secondary border-subtle"
                    }`}
                  >
                    {pair.id}: {allowed ? "Ativo" : "Inativo"}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 4. Política de Auto-Pausa de Lastro (ReserveAttestation) */}
        <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-ink">
              4. Auto-Pausa por Déficit/Expiração de Lastro
            </h3>
            <p className="text-xs text-ink-secondary mt-1">
              Define por moeda se o módulo{" "}
              {advancedData ? (
                <code className="font-mono text-ink">ReserveAttestation</code>
              ) : (
                "de Prova de Lastro"
              )}{" "}
              pausa o ativo automaticamente em déficit ou expiração.
            </p>
          </div>

          <div className="space-y-2.5">
            {REGULATED_TOKENS.map((t) => {
              const enabled = cfg?.autoPauseByToken[t.symbol] ?? false;
              const tokenAddr = contracts[t.contractKey];
              return (
                <div
                  key={t.symbol}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle bg-elevated-soft/60 px-3.5 py-2.5"
                >
                  <div className="flex items-center gap-2.5 text-sm">
                    <span className="font-mono font-bold text-ink">
                      {t.symbol}
                    </span>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                        enabled
                          ? "bg-success-soft text-success-text border-success-border"
                          : "bg-warning-soft text-warning-text border-warning-border"
                      }`}
                    >
                      {enabled ? "Auto-pausa ATIVA" : "Auto-pausa DESLIGADA"}
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={
                      !canWrite ||
                      busyKey !== null ||
                      !contracts.reserveAttestation ||
                      !tokenAddr
                    }
                    onClick={() => {
                      if (!contracts.reserveAttestation || !tokenAddr) return;
                      const nextEnabled = !enabled;
                      const reason = `POLICY_AUTOPAUSE_${t.symbol.toUpperCase()}_${nextEnabled ? "ON" : "OFF"}`;
                      const data = encodeFunctionData({
                        abi: ReserveAttestationAbi,
                        functionName: "setAutoPauseEnabled",
                        args: [tokenAddr, nextEnabled, reason],
                      });
                      return scheduleViaTimelock({
                        key: `autopause-${t.symbol}`,
                        sandboxBody: {
                          opType: "setAutoPauseEnabled",
                          token: t.symbol,
                          enabled: nextEnabled,
                          reason,
                        },
                        target: contracts.reserveAttestation,
                        data,
                        summary: `Auto-pausa (${t.symbol}) → ${nextEnabled ? "Ativada" : "Desativada"}`,
                        token: t.symbol,
                      });
                    }}
                    className="vault-btn-secondary min-h-[34px] rounded-lg px-3.5 py-1.5 text-xs font-semibold disabled:opacity-45 cursor-pointer"
                  >
                    {busyKey === `autopause-${t.symbol}`
                      ? "Agendando…"
                      : enabled
                        ? "Agendar Desativação"
                        : "Agendar Ativação"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* 5. Gestão de Qualquer Jurisdição ISO (1..999) */}
        <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-ink">
              5. Política Global de Jurisdições (Qualquer Código ISO)
            </h3>
            <p className="text-xs text-ink-secondary mt-1">
              Consulte e habilite/bloqueie qualquer código numérico ISO 3166-1 (1..999) via{" "}
              {advancedData ? (
                <code className="font-mono text-ink">COMPLIANCE_ROLE</code>
              ) : (
                "Compliance"
              )}
              .
            </p>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {ISO_PRESETS.map((preset) => (
              <button
                key={preset.code}
                type="button"
                onClick={() => setIsoCodeInput(String(preset.code))}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold border cursor-pointer ${
                  parsedIsoCode === preset.code
                    ? "bg-gold-soft text-gold border-gold-border"
                    : "bg-elevated text-ink-secondary border-subtle hover:text-ink"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <label className="block text-xs font-semibold text-ink-secondary space-y-1 flex-1 min-w-[140px]">
              <span>Código ISO (1..999)</span>
              <input
                type="number"
                min={1}
                max={999}
                value={isoCodeInput}
                onChange={(e) => setIsoCodeInput(e.target.value)}
                className="vault-input w-full rounded-lg px-3 py-2 text-sm font-mono"
              />
            </label>

            <div className="text-xs pb-2.5 min-w-[140px]">
              <div className="text-ink-muted">
                {parsedIsoCode !== null
                  ? formatJurisdictionLabel(parsedIsoCode)
                  : "Código inválido"}
              </div>
              {parsedIsoCode !== null && cfg && (
                <strong
                  className={
                    cfg.isoAllowed ? "text-success-text" : "text-danger-text"
                  }
                >
                  {cfg.isoAllowed ? "PERMITIDA ON-CHAIN" : "BLOQUEADA ON-CHAIN"}
                </strong>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!canWrite || busyKey !== null || parsedIsoCode === null}
              onClick={() => handleJurisdictionToggle(true)}
              className="vault-btn-success min-h-[36px] rounded-lg px-4 py-1.5 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
            >
              Permitir ISO {parsedIsoCode ?? ""}
            </button>
            <button
              type="button"
              disabled={!canWrite || busyKey !== null || parsedIsoCode === null}
              onClick={() => handleJurisdictionToggle(false)}
              className="vault-btn-danger min-h-[36px] rounded-lg px-4 py-1.5 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
            >
              Bloquear ISO {parsedIsoCode ?? ""}
            </button>
          </div>
        </div>

        {/* 6. Cadastro / Edição de Qualquer Carteira EVM */}
        <div className="vault-card-elevated rounded-xl p-4 sm:p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-ink">
              6. Cadastrar / Editar Qualquer Carteira EVM
            </h3>
            <p className="text-xs text-ink-secondary mt-1">
              Aprove ou atualize qualquer endereço EVM fora da lista fixa{" "}
              <code className="font-mono text-ink">W1..W9</code> (Zero PII — apenas endereço,
              ISO, validade KYC e carência).
            </p>
          </div>

          <label className="block text-xs font-semibold text-ink-secondary space-y-1">
            <span>Endereço EVM da Carteira (0x…)</span>
            <input
              type="text"
              placeholder="0x0000000000000000000000000000000000000000"
              value={customWalletInput}
              onChange={(e) => setCustomWalletInput(e.target.value)}
              className="vault-input w-full rounded-lg px-3 py-2 text-xs sm:text-sm font-mono"
            />
          </label>

          <div className="grid grid-cols-3 gap-2.5">
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>ISO (1..999)</span>
              <input
                type="number"
                min={1}
                max={999}
                value={customJurInput}
                onChange={(e) => setCustomJurInput(e.target.value)}
                className="vault-input w-full rounded-lg px-2.5 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>KYC (dias)</span>
              <input
                type="number"
                min={1}
                max={730}
                value={customKycDaysInput}
                onChange={(e) => setCustomKycDaysInput(e.target.value)}
                className="vault-input w-full rounded-lg px-2.5 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-semibold text-ink-secondary space-y-1">
              <span>Carência (h)</span>
              <input
                type="number"
                min={0}
                max={720}
                value={customLockupHoursInput}
                onChange={(e) => setCustomLockupHoursInput(e.target.value)}
                className="vault-input w-full rounded-lg px-2.5 py-2 text-sm font-mono"
              />
            </label>
          </div>

          <button
            type="button"
            disabled={!canWrite || busyKey !== null || !customWalletInput.trim()}
            onClick={handleUpsertCustomWallet}
            className="vault-btn-gold min-h-[38px] rounded-lg px-4 py-2 text-xs sm:text-sm font-semibold disabled:opacity-45 cursor-pointer"
          >
            {busyKey === "upsert-custom-wallet"
              ? "Gravando no IdentityRegistry…"
              : "Cadastrar / Atualizar Carteira"}
          </button>
        </div>
      </div>
    </section>
  );
}
