import {
  ComplianceErrorCode,
  translateCustomError,
  type TranslatedFailureItem,
  type TranslationOptions,
} from "@rwa/shared";
import { BaseError, decodeErrorResult, isHex, type Abi, type Hex } from "viem";
import {
  ComplianceEngineAbi,
  IdentityRegistryAbi,
  ProtocolTimelockAbi,
  RegulatedTokenAbi,
  ReserveAttestationAbi,
  SecondaryMarketAbi,
} from "@/abi";

/**
 * ABI combinado dos contratos principais do protocolo para decodificação unificada de Custom Errors.
 */
export const PROTOCOL_COMBINED_ABI = [
  ...RegulatedTokenAbi,
  ...ComplianceEngineAbi,
  ...SecondaryMarketAbi,
  ...IdentityRegistryAbi,
  ...ReserveAttestationAbi,
  ...ProtocolTimelockAbi,
] as const;

export interface DecodedProtocolError {
  translated: TranslatedFailureItem;
  errorName: string | null;
  rawData: Hex | null;
  isUserRejected: boolean;
  rawMessage: string;
}

interface AbiErrorDef {
  type: "error";
  name: string;
  inputs?: readonly { name?: string; type: string }[];
}

const EXTRA_CONTRACT_ERRORS: Readonly<
  Record<
    string,
    { ruleName: string; titlePtBr: string; messagePtBr: string; actionPtBr: string }
  >
> = {
  InvalidWalletAddress: {
    ruleName: "Registro de Identidades",
    titlePtBr: "Endereço de carteira inválido",
    messagePtBr: "O endereço EVM informado é inválido ou zero.",
    actionPtBr: "Informe um endereço EVM válido diferente de 0x0000...0000.",
  },
  InvalidJurisdiction: {
    ruleName: "Registro de Identidades",
    titlePtBr: "Código de jurisdição inválido",
    messagePtBr: "O código ISO de jurisdição informado não é permitido (código 0 é proibido).",
    actionPtBr: "Informe um código ISO numérico válido (ex.: 76 Brasil, 620 Portugal, 276 Alemanha).",
  },
  InvalidKycExpiration: {
    ruleName: "Registro de Identidades",
    titlePtBr: "Validade do KYC inválida",
    messagePtBr: "A data de expiração do KYC precisa ser posterior ao timestamp atual da rede.",
    actionPtBr: "Defina uma validade futura (ex.: +365 dias).",
  },
  IdentityNotRegistered: {
    ruleName: "Registro de Identidades",
    titlePtBr: "Carteira ainda não cadastrada",
    messagePtBr: "Esta carteira ainda não possui registro técnico no IdentityRegistry.",
    actionPtBr: "Utilize 'Aprovar / Cadastrar' (setIdentity) antes de renovar KYC ou alterar carência.",
  },
  EmptyReason: {
    ruleName: "Governança & Auditoria",
    titlePtBr: "Motivo técnico obrigatório",
    messagePtBr: "A ação administrativa exige um código ou motivo técnico não vazio para trilha de auditoria.",
    actionPtBr: "Informe um motivo técnico sem dados pessoais (ex.: DEMO_REVOKED_WALLET).",
  },
  AccessControlUnauthorizedAccount: {
    ruleName: "Controle de Acesso (RBAC)",
    titlePtBr: "Carteira sem permissão administrativa",
    messagePtBr:
      "A carteira assinante não possui o papel segregado (COMPLIANCE_ROLE, ISSUER_ROLE, GOVERNANCE_ROLE via Timelock, PAUSER_ROLE ou ATTESTER_ROLE) exigido por esta operação.",
    actionPtBr:
      "Use o Modo Sandbox (roteado automaticamente para o papel segregado correto) ou execute via ProtocolTimelock / carteira autorizada.",
  },
  AccessControlEnforcedDefaultAdminDelay: {
    ruleName: "Governança — Admin em 2 Etapas",
    titlePtBr: "Atraso obrigatório de transferência de Admin ativo",
    messagePtBr:
      "A transferência de DEFAULT_ADMIN_ROLE exige aguardar o período de segurança (48h) antes da aceitação final.",
    actionPtBr:
      "Aguarde o vencimento do prazo agendado antes de chamar acceptDefaultAdminTransfer.",
  },
  AccessControlInvalidDefaultAdmin: {
    ruleName: "Governança — Admin em 2 Etapas",
    titlePtBr: "Endereço de administrador padrão inválido",
    messagePtBr:
      "O endereço informado para DEFAULT_ADMIN_ROLE não pode ser zero (0x0000...0000).",
    actionPtBr: "Informe um endereço válido (ex.: Multisig Safe).",
  },
  TimelockUnexpectedOperationState: {
    ruleName: "Governança — Timelock",
    titlePtBr: "Operação ainda em atraso de segurança ou já executada",
    messagePtBr:
      "Esta operação do ProtocolTimelock ainda não completou o tempo mínimo de espera (delay) ou já foi executada/cancelada anteriormente.",
    actionPtBr:
      "Aguarde a contagem regressiva do Timelock chegar a zero e tente executar novamente.",
  },
  TimelockInsufficientDelay: {
    ruleName: "Governança — Timelock",
    titlePtBr: "Delay abaixo do mínimo exigido pelo Timelock",
    messagePtBr:
      "O atraso informado no agendamento é menor que o minDelay configurado no ProtocolTimelock.",
    actionPtBr:
      "Utilize um atraso maior ou igual ao minDelay ativo na rede.",
  },
  TimelockUnauthorizedCaller: {
    ruleName: "Governança — Timelock",
    titlePtBr: "Chamador não autorizado no Timelock",
    messagePtBr:
      "Apenas contas com PROPOSER_ROLE / EXECUTOR_ROLE no ProtocolTimelock podem agendar ou executar operações estruturais.",
    actionPtBr:
      "Use o Modo Sandbox (papel GOVERNANCE) ou conecte a carteira autorizada do Timelock.",
  },
  InvalidConcentrationBps: {
    ruleName: "Configuração de Compliance",
    titlePtBr: "Limite de concentração inválido",
    messagePtBr:
      "O teto de concentração deve estar entre 1 bps (0,01%) e 10.000 bps (100%).",
    actionPtBr: "Informe um percentual válido (ex.: 20% = 2.000 bps).",
  },
  InvalidComplianceEngine: {
    ruleName: "Upgrade de Compliance",
    titlePtBr: "Novo motor de compliance incompatível",
    messagePtBr:
      "O contrato informado é inválido ou não implementa a interface ERC-165 IComplianceEngine.",
    actionPtBr: "Verifique o endereço do contrato ComplianceEngine implantado.",
  },
  SameComplianceEngine: {
    ruleName: "Upgrade de Compliance",
    titlePtBr: "Motor de compliance já está ativo",
    messagePtBr:
      "O endereço informado já é o ComplianceEngine atualmente vinculado ao token.",
    actionPtBr: "Informe o endereço de uma nova versão do motor para upgrade.",
  },
  InvalidReserveAttestation: {
    ruleName: "Prova de Lastro (ReserveAttestation)",
    titlePtBr: "Módulo de lastro incompatível",
    messagePtBr:
      "O endereço informado não implementa a interface ERC-165 IReserveAttestation.",
    actionPtBr: "Verifique o endereço oficial do contrato ReserveAttestation.",
  },
  IdenticalTokenPair: {
    ruleName: "Mercado Secundário",
    titlePtBr: "Par de moedas idêntico",
    messagePtBr:
      "Não é permitido configurar um par de negociação com a mesma moeda na base e na cotação.",
    actionPtBr: "Selecione duas moedas reguladas distintas (ex.: EURt e USDt).",
  },
  InvalidTokenAddress: {
    ruleName: "Prova de Lastro (ReserveAttestation)",
    titlePtBr: "Endereço de token regulado inválido",
    messagePtBr:
      "O endereço de token informado para atestação ou watchdog de lastro é inválido ou nulo.",
    actionPtBr: "Selecione um token regulado válido (EURt, USDt ou GBPt).",
  },
  InvalidReportHash: {
    ruleName: "Prova de Lastro (ReserveAttestation)",
    titlePtBr: "Hash do relatório técnico inválido",
    messagePtBr:
      "A publicação de atestação exige um hash criptográfico (bytes32) não nulo do relatório técnico off-chain.",
    actionPtBr:
      "Informe um hash keccak256 válido do documento técnico de custódia (Zero PII).",
  },
  InvalidValidityWindow: {
    ruleName: "Prova de Lastro (ReserveAttestation)",
    titlePtBr: "Janela de validade da atestação inválida",
    messagePtBr:
      "O timestamp de expiração (validUntil) precisa ser estritamente posterior ao horário atual do bloco na rede.",
    actionPtBr:
      "Defina uma validade futura (ex.: +30 dias) para publicar a atestação de lastro.",
  },
  ERC20InsufficientBalance: {
    ruleName: "Saldo ERC-20",
    titlePtBr: "Saldo disponível insuficiente",
    messagePtBr: "A carteira remetente não possui saldo disponível suficiente para completar a operação.",
    actionPtBr: "Reduza o valor ou verifique se parte do saldo está retida em escrow no Mercado Secundário.",
  },
  ERC20InsufficientAllowance: {
    ruleName: "Aprovação ERC-20",
    titlePtBr: "Allowance insuficiente para o escrow",
    messagePtBr: "É necessário aprovar (approve) o contrato SecondaryMarket antes de bloquear ativos em escrow.",
    actionPtBr: "Confirme a etapa de aprovação de saldo e repita a operação.",
  },
  EnforcedPause: {
    ruleName: "Pausa Emergencial",
    titlePtBr: "Contrato pausado",
    messagePtBr: "O contrato encontra-se pausado pela governança.",
    actionPtBr: "Despause o ativo no Simulador de Compliance antes de movimentá-lo.",
  },
  ExpectedPause: {
    ruleName: "Pausa Emergencial",
    titlePtBr: "Contrato não está pausado",
    messagePtBr: "O ativo já está ativo e não precisa ser despausado.",
    actionPtBr: "Atualize o painel para sincronizar o estado atual.",
  },
};

function findErrorInputs(errorName: string): readonly { name?: string }[] {
  for (const entry of PROTOCOL_COMBINED_ABI as unknown as readonly AbiErrorDef[]) {
    if (entry.type === "error" && entry.name === errorName) {
      return entry.inputs ?? [];
    }
  }
  return [];
}

function mapArgsByName(
  errorName: string,
  rawArgs: readonly unknown[] | undefined,
): Record<string, unknown> {
  if (!rawArgs || rawArgs.length === 0) return {};
  const inputs = findErrorInputs(errorName);
  const mapped: Record<string, unknown> = {};
  rawArgs.forEach((value, index) => {
    const paramName = inputs[index]?.name;
    if (paramName) {
      mapped[paramName] = value;
    }
  });
  return mapped;
}

/**
 * Extrai recursivamente payload hexadecimal de revert (`0x...`) a partir de erros `viem`, MetaMask ou JSON-RPC.
 */
export function extractRevertData(error: unknown, depth = 0): Hex | null {
  if (!error || depth > 8) return null;

  if (typeof error === "string") {
    const trimmed = error.trim();
    if (isHex(trimmed) && trimmed.length >= 10) {
      return trimmed;
    }
    const match = trimmed.match(/0x[0-9a-fA-F]{8,}/);
    if (match && isHex(match[0])) {
      return match[0];
    }
    return null;
  }

  if (typeof error !== "object") return null;

  const obj = error as Record<string, unknown>;

  // Caso clássico do viem: `data` como Hex direto ou objeto `{ data: Hex }`
  if (typeof obj.data === "string" && isHex(obj.data) && obj.data.length >= 10) {
    return obj.data;
  }
  if (obj.data && typeof obj.data === "object") {
    const nestedData = extractRevertData(obj.data, depth + 1);
    if (nestedData) return nestedData;
  }

  if (typeof obj.raw === "string" && isHex(obj.raw) && obj.raw.length >= 10) {
    return obj.raw;
  }

  if (obj.cause) {
    const fromCause = extractRevertData(obj.cause, depth + 1);
    if (fromCause) return fromCause;
  }

  if (obj.error) {
    const fromInner = extractRevertData(obj.error, depth + 1);
    if (fromInner) return fromInner;
  }

  // Fallback textual apenas em campos específicos (`details` / `shortMessage` / `message`)
  for (const field of ["details", "shortMessage", "message"] as const) {
    const val = obj[field];
    if (typeof val === "string") {
      // Evita capturar endereços (42 chars) ou txHash (66 chars) sem contexto de revert
      const customMatch = val.match(
        /(?:data[:=\s"]+|revert(?:ed)?[^0]*|custom error[^0]*)(0x[0-9a-fA-F]{8,})/i,
      );
      if (customMatch && isHex(customMatch[1])) {
        return customMatch[1];
      }
    }
  }

  return null;
}

function isUserRejectedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const obj = error as Record<string, unknown>;
  if (obj.code === 4001 || obj.name === "UserRejectedRequestError") return true;
  const msg = String(obj.shortMessage ?? obj.message ?? "").toLowerCase();
  if (
    msg.includes("user rejected") ||
    msg.includes("user denied") ||
    msg.includes("rejected the request")
  ) {
    return true;
  }
  if (obj.cause) return isUserRejectedError(obj.cause);
  return false;
}

function extractRawMessage(error: unknown): string {
  if (!error) return "Erro desconhecido";
  if (error instanceof BaseError) {
    return error.shortMessage || error.message;
  }
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * Decodifica qualquer erro de contrato/RPC/MetaMask em um diagnóstico amigável em português
 * utilizando `viem.decodeErrorResult` + `@rwa/shared.translateCustomError`.
 */
export function decodeProtocolError(
  error: unknown,
  context: TranslationOptions = {},
): DecodedProtocolError {
  const rawMessage = extractRawMessage(error);

  if (isUserRejectedError(error)) {
    return {
      translated: {
        code: ComplianceErrorCode.OK,
        id: "USER_REJECTED",
        bitHex: "0x0000",
        customErrorName: null,
        ruleName: "Assinatura da Carteira",
        titlePtBr: "Assinatura cancelada pelo usuário",
        messagePtBr: "Você cancelou a confirmação da transação na sua carteira.",
        actionPtBr: "Clique novamente no botão de execução caso deseje assinar a operação.",
      },
      errorName: null,
      rawData: null,
      isUserRejected: true,
      rawMessage,
    };
  }

  // 1. Tenta decodificar data hexadecimal via ABI combinado
  const rawData = extractRevertData(error);
  if (rawData) {
    try {
      const decoded = decodeErrorResult({
        abi: PROTOCOL_COMBINED_ABI as unknown as Abi,
        data: rawData,
      });
      const argsMap = mapArgsByName(decoded.errorName, decoded.args);

      const extra = EXTRA_CONTRACT_ERRORS[decoded.errorName];
      if (extra) {
        return {
          translated: {
            code: ComplianceErrorCode.OK,
            id: decoded.errorName,
            bitHex: "0x0000",
            customErrorName: decoded.errorName,
            ...extra,
          },
          errorName: decoded.errorName,
          rawData,
          isUserRejected: false,
          rawMessage,
        };
      }

      const translated = translateCustomError(decoded.errorName, argsMap, context);
      return {
        translated,
        errorName: decoded.errorName,
        rawData,
        isUserRejected: false,
        rawMessage,
      };
    } catch {
      // Continua para detecção textual de Custom Error já decodificado pelo viem
    }
  }

  // 2. Se o próprio viem já trouxe `errorName` no objeto `cause.data` ou na mensagem
  const knownErrorNames = [
    "TokenPaused",
    "ZeroTransferAmount",
    "SenderNotRegistered",
    "SenderRevoked",
    "SenderKycExpired",
    "RecipientNotRegistered",
    "RecipientRevoked",
    "RecipientKycExpired",
    "SenderJurisdictionBlocked",
    "RecipientJurisdictionBlocked",
    "SenderLockupActive",
    "ConcentrationLimitExceeded",
    "ReserveAttestationInvalid",
    "OfferNotFound",
    "OfferNotOpen",
    "OfferExpired",
    "OfferNotYetExpired",
    "BidNotFound",
    "BidNotOpen",
    "BidExpired",
    "BidMismatchOffer",
    "SelfTradeNotAllowed",
    "UnauthorizedMarketAction",
    "InvalidExpiration",
    "UnsupportedTokenPair",
    "BidBelowMinPrice",
    "InvalidFeeConfiguration",
    "InvalidAddress",
    "ZeroAmount",
    ...Object.keys(EXTRA_CONTRACT_ERRORS),
  ];

  for (const name of knownErrorNames) {
    if (rawMessage.includes(name)) {
      const extra = EXTRA_CONTRACT_ERRORS[name];
      if (extra) {
        return {
          translated: {
            code: ComplianceErrorCode.OK,
            id: name,
            bitHex: "0x0000",
            customErrorName: name,
            ...extra,
          },
          errorName: name,
          rawData,
          isUserRejected: false,
          rawMessage,
        };
      }
      return {
        translated: translateCustomError(name, {}, context),
        errorName: name,
        rawData,
        isUserRejected: false,
        rawMessage,
      };
    }
  }

  // 3. Fallback genérico amigável
  return {
    translated: translateCustomError("", {}, context),
    errorName: null,
    rawData,
    isUserRejected: false,
    rawMessage,
  };
}

/**
 * Remove ruídos técnicos de bibliotecas (`Version: @wagmi/core@...`, `Docs: https://...`, `Details:`)
 * quando o usuário está no modo padrão (sem Dados Avançados).
 */
export function sanitizeUiErrorMessage(
  raw: string | null | undefined,
  advancedData: boolean,
): string {
  if (!raw) return "Não foi possível concluir a operação no momento.";
  if (advancedData) return raw;

  const lower = raw.toLowerCase();
  if (
    lower.includes("provider not found") ||
    lower.includes("connector not found")
  ) {
    return "Nenhuma extensão de carteira EVM (como MetaMask) foi detectada neste navegador.";
  }
  if (lower.includes("user rejected") || lower.includes("user denied")) {
    return "A solicitação foi cancelada na carteira.";
  }

  const cleaned = raw
    .replace(/\bVersion:\s*[^\n]+/gi, "")
    .replace(/\bDocs:\s*https?:\/\/\S+/gi, "")
    .replace(/\bURL:\s*https?:\/\/\S+/gi, "")
    .replace(/\bRequest body:\s*[^\n]+/gi, "")
    .replace(/\s+/g, " ")
    .trim();

  return cleaned || "Não foi possível concluir a operação no momento.";
}
