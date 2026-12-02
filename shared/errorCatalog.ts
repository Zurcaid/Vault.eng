/**
 * Catálogo Canônico de Erros de Compliance, Mercado Secundário e Proteção ao Vendedor.
 *
 * Alinhamento 1:1 com:
 * - `contracts/src/interfaces/IComplianceEngine.sol`
 * - `contracts/src/interfaces/ISecondaryMarket.sol`
 * - `docs/02-matriz-decisoes.md`
 * - `docs/03-modelo-economico.md`
 *
 * Aviso: A implementação técnica de controles on-chain (ERC-20 / inspiração ERC-3643)
 * não equivale a certificação ou autorização regulatória.
 */

export const TOKEN_DECIMALS = 6 as const;
export const TOKEN_SCALE = 1_000_000n;
export const BPS_DENOMINATOR = 10_000n;

export const DEFAULT_ECONOMIC_PARAMS = {
  maxPenaltyBps: 500n, // 5,00% no dia 30 (150 dias restantes)
  earlyExitWindowSeconds: 150n * 86_400n, // 150 dias = 12_960_000 s
  sellerFeeBps: 50n, // 0,50%
  buyerFeeBps: 50n, // 0,50%
  primaryFeeBps: 50n, // 0,50%
} as const;

// -----------------------------------------------------------------------------
// 1. Códigos de Compliance e Bitmask (Alinhados 1:1 com IComplianceEngine.sol)
// -----------------------------------------------------------------------------

export const ComplianceErrorCode = {
  OK: 0,
  TOKEN_PAUSED: 1,
  ZERO_AMOUNT: 2,
  SENDER_NOT_REGISTERED: 3,
  SENDER_REVOKED: 4,
  SENDER_KYC_EXPIRED: 5,
  RECIPIENT_NOT_REGISTERED: 6,
  RECIPIENT_REVOKED: 7,
  RECIPIENT_KYC_EXPIRED: 8,
  SENDER_JURISDICTION_BLOCKED: 9,
  RECIPIENT_JURISDICTION_BLOCKED: 10,
  SENDER_LOCKUP_ACTIVE: 11,
  CONCENTRATION_LIMIT_EXCEEDED: 12,
  RESERVE_ATTESTATION_INVALID: 13,
} as const;

export type ComplianceErrorCode =
  (typeof ComplianceErrorCode)[keyof typeof ComplianceErrorCode];

export type NonZeroComplianceErrorCode = Exclude<ComplianceErrorCode, 0>;

export const ComplianceFailureBit: Record<NonZeroComplianceErrorCode, number> = {
  [ComplianceErrorCode.TOKEN_PAUSED]: 1 << 0, // 0x0001
  [ComplianceErrorCode.ZERO_AMOUNT]: 1 << 1, // 0x0002
  [ComplianceErrorCode.SENDER_NOT_REGISTERED]: 1 << 2, // 0x0004
  [ComplianceErrorCode.SENDER_REVOKED]: 1 << 3, // 0x0008
  [ComplianceErrorCode.SENDER_KYC_EXPIRED]: 1 << 4, // 0x0010
  [ComplianceErrorCode.RECIPIENT_NOT_REGISTERED]: 1 << 5, // 0x0020
  [ComplianceErrorCode.RECIPIENT_REVOKED]: 1 << 6, // 0x0040
  [ComplianceErrorCode.RECIPIENT_KYC_EXPIRED]: 1 << 7, // 0x0080
  [ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED]: 1 << 8, // 0x0100
  [ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED]: 1 << 9, // 0x0200
  [ComplianceErrorCode.SENDER_LOCKUP_ACTIVE]: 1 << 10, // 0x0400
  [ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED]: 1 << 11, // 0x0800
  [ComplianceErrorCode.RESERVE_ATTESTATION_INVALID]: 1 << 12, // 0x1000
} as const;

export const ORDERED_COMPLIANCE_ERROR_CODES: readonly NonZeroComplianceErrorCode[] = [
  ComplianceErrorCode.TOKEN_PAUSED,
  ComplianceErrorCode.ZERO_AMOUNT,
  ComplianceErrorCode.SENDER_NOT_REGISTERED,
  ComplianceErrorCode.SENDER_REVOKED,
  ComplianceErrorCode.SENDER_KYC_EXPIRED,
  ComplianceErrorCode.RECIPIENT_NOT_REGISTERED,
  ComplianceErrorCode.RECIPIENT_REVOKED,
  ComplianceErrorCode.RECIPIENT_KYC_EXPIRED,
  ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED,
  ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED,
  ComplianceErrorCode.SENDER_LOCKUP_ACTIVE,
  ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED,
  ComplianceErrorCode.RESERVE_ATTESTATION_INVALID,
] as const;

/**
 * Espelho TypeScript de `IComplianceEngine.ComplianceDiagnosis` (compatível com retorno `viem`).
 */
export interface ComplianceDiagnosis {
  allowed: boolean;
  primaryCode: number;
  failureMask: number;
  maxAllowedAmount: bigint;
  lockupRemainingSeconds: bigint;
  kycExpiredSinceSeconds: bigint;
  recipientKycExpiredSinceSeconds?: bigint;
  senderJurisdiction?: number;
  recipientJurisdiction?: number;
}

export interface TranslationOptions {
  tokenSymbol?: string;
  decimals?: number;
  maxConcentrationBps?: number;
  nowUnixSeconds?: number;
}

export interface TranslatedFailureItem {
  code: ComplianceErrorCode;
  id: string;
  bitHex: string;
  customErrorName: string | null;
  ruleName: string;
  titlePtBr: string;
  messagePtBr: string;
  actionPtBr: string;
  /** Sugestão numérica para botão rápido "Ajustar para o máximo" quando aplicável. */
  suggestedMaxAmount?: bigint;
}

export interface TranslatedDiagnosis {
  allowed: boolean;
  primaryCode: ComplianceErrorCode;
  failureMask: number;
  failureMaskHex: string;
  primary: TranslatedFailureItem;
  failures: TranslatedFailureItem[];
  hasMultipleFailures: boolean;
}

// -----------------------------------------------------------------------------
// 2. Utilitários de Formatação em Português (6 Casas Decimais e Durações)
// -----------------------------------------------------------------------------

export const JURISDICTION_LABELS: Readonly<Record<number, string>> = {
  76: "Brasil (ISO 76)",
  620: "Portugal (ISO 620)",
  276: "Alemanha (ISO 276)",
  840: "Estados Unidos (ISO 840)",
  826: "Reino Unido (ISO 826)",
  999: "Jurisdição Restrita (ISO 999)",
};

export function formatJurisdictionLabel(code?: number): string {
  if (code === undefined || code === 0) {
    return "jurisdição não informada";
  }
  return JURISDICTION_LABELS[code] ?? `Código ISO ${code}`;
}

/**
 * Formata valores inteiros de 6 casas decimais em padrão pt-BR.
 * Exibe 2 casas decimais quando redondo (ex.: `320,00`) e expande até a 6ª casa
 * significativa quando houver fração (ex.: `320,000001`), preservando fronteiras exatas.
 */
export function formatTokenAmountPtBr(
  amount: bigint,
  decimals: number = TOKEN_DECIMALS,
): string {
  const isNegative = amount < 0n;
  const abs = isNegative ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const integerPart = abs / scale;
  const fractionPart = abs % scale;

  const formattedInt = integerPart
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");

  const rawFraction = fractionPart.toString().padStart(decimals, "0");
  const trimmedFraction = rawFraction.replace(/0+$/, "");
  const displayFraction =
    trimmedFraction.length <= 2
      ? rawFraction.slice(0, 2)
      : trimmedFraction;

  return `${isNegative ? "-" : ""}${formattedInt},${displayFraction}`;
}

export function formatDurationPtBr(secondsInput: bigint | number): string {
  const totalSeconds =
    typeof secondsInput === "bigint"
      ? Number(secondsInput < 0n ? 0n : secondsInput)
      : Math.max(0, Math.floor(secondsInput));

  if (totalSeconds === 0) {
    return "menos de 1 minuto";
  }

  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;

  if (days > 0) {
    const dayLabel = days === 1 ? "1 dia" : `${days} dias`;
    if (hours > 0) {
      const hourLabel = hours === 1 ? "1 hora" : `${hours} horas`;
      return `${dayLabel} e ${hourLabel}`;
    }
    return dayLabel;
  }

  if (hours > 0) {
    const hourLabel = hours === 1 ? "1 hora" : `${hours} horas`;
    if (minutes > 0) {
      const minLabel = minutes === 1 ? "1 minuto" : `${minutes} minutos`;
      return `${hourLabel} e ${minLabel}`;
    }
    return hourLabel;
  }

  if (minutes > 0) {
    return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
  }

  return seconds === 1 ? "1 segundo" : `${seconds} segundos`;
}

export function formatBpsPercentPtBr(bps: number | bigint): string {
  const value = Number(bps) / 100;
  return `${value.toFixed(2).replace(".", ",")}%`;
}

export function toHexMask(mask: number): string {
  return `0x${(mask & 0xffff).toString(16).toUpperCase().padStart(4, "0")}`;
}

// -----------------------------------------------------------------------------
// 3. Catálogo 1:1 de Códigos de Compliance (0..13)
// -----------------------------------------------------------------------------

interface CatalogEntryDefinition {
  code: ComplianceErrorCode;
  id: string;
  bit: number;
  bitHex: string;
  customErrorName: string | null;
  ruleName: string;
  titlePtBr: string;
  buildMessage: (diagnosis: ComplianceDiagnosis, opts: Required<TranslationOptions>) => string;
  buildAction: (diagnosis: ComplianceDiagnosis, opts: Required<TranslationOptions>) => string;
}

const DEFAULT_OPTIONS: Required<TranslationOptions> = {
  tokenSymbol: "EURt",
  decimals: TOKEN_DECIMALS,
  maxConcentrationBps: 2000,
  nowUnixSeconds: 0,
};

export const COMPLIANCE_ERROR_CATALOG: Readonly<
  Record<ComplianceErrorCode, CatalogEntryDefinition>
> = {
  [ComplianceErrorCode.OK]: {
    code: ComplianceErrorCode.OK,
    id: "OK",
    bit: 0,
    bitHex: "0x0000",
    customErrorName: null,
    ruleName: "Todas as regras aprovadas",
    titlePtBr: "Transferência elegível",
    buildMessage: () =>
      "Transferência elegível conforme todas as regras de conformidade.",
    buildAction: () => "Prossiga com a confirmação da operação na carteira.",
  },
  [ComplianceErrorCode.TOKEN_PAUSED]: {
    code: ComplianceErrorCode.TOKEN_PAUSED,
    id: "TOKEN_PAUSED",
    bit: ComplianceFailureBit[ComplianceErrorCode.TOKEN_PAUSED],
    bitHex: "0x0001",
    customErrorName: "TokenPaused",
    ruleName: "Pré-regra 0A — Pausa Global",
    titlePtBr: "Ativo temporariamente pausado",
    buildMessage: (_d, opts) =>
      `As movimentações de ${opts.tokenSymbol} estão temporariamente pausadas por medida de segurança.`,
    buildAction: () =>
      "Aguarde o restabelecimento operacional pela governança antes de enviar novamente.",
  },
  [ComplianceErrorCode.ZERO_AMOUNT]: {
    code: ComplianceErrorCode.ZERO_AMOUNT,
    id: "ZERO_AMOUNT",
    bit: ComplianceFailureBit[ComplianceErrorCode.ZERO_AMOUNT],
    bitHex: "0x0002",
    customErrorName: "ZeroTransferAmount",
    ruleName: "Pré-regra 0B — Valor Nulo",
    titlePtBr: "Valor inválido",
    buildMessage: () =>
      "O valor informado para a transferência deve ser maior que zero.",
    buildAction: (_d, opts) =>
      `Informe uma quantidade igual ou superior a 0,000001 ${opts.tokenSymbol}.`,
  },
  [ComplianceErrorCode.SENDER_NOT_REGISTERED]: {
    code: ComplianceErrorCode.SENDER_NOT_REGISTERED,
    id: "SENDER_NOT_REGISTERED",
    bit: ComplianceFailureBit[ComplianceErrorCode.SENDER_NOT_REGISTERED],
    bitHex: "0x0004",
    customErrorName: "SenderNotRegistered",
    ruleName: "Regra 1A — Identidade do Remetente",
    titlePtBr: "Carteira remetente não cadastrada",
    buildMessage: () =>
      "Sua carteira ainda não possui cadastro de verificação aprovado.",
    buildAction: () =>
      "Conclua a verificação cadastral (KYC) com o emissor antes de transferir ativos.",
  },
  [ComplianceErrorCode.SENDER_REVOKED]: {
    code: ComplianceErrorCode.SENDER_REVOKED,
    id: "SENDER_REVOKED",
    bit: ComplianceFailureBit[ComplianceErrorCode.SENDER_REVOKED],
    bitHex: "0x0008",
    customErrorName: "SenderRevoked",
    ruleName: "Regra 1B — Identidade do Remetente",
    titlePtBr: "Carteira remetente revogada",
    buildMessage: () =>
      "O cadastro da sua carteira foi revogado e não pode enviar ativos.",
    buildAction: () =>
      "Entre em contato com o time de compliance para regularizar o status da carteira.",
  },
  [ComplianceErrorCode.SENDER_KYC_EXPIRED]: {
    code: ComplianceErrorCode.SENDER_KYC_EXPIRED,
    id: "SENDER_KYC_EXPIRED",
    bit: ComplianceFailureBit[ComplianceErrorCode.SENDER_KYC_EXPIRED],
    bitHex: "0x0010",
    customErrorName: "SenderKycExpired",
    ruleName: "Regra 1C — Expiração Automática do Remetente",
    titlePtBr: "Cadastro do remetente expirado",
    buildMessage: (d) =>
      d.kycExpiredSinceSeconds === 0n
        ? "A validade do seu cadastro de verificação expirou automaticamente agora mesmo (menos de 1 minuto)."
        : `A validade do seu cadastro de verificação expirou automaticamente há ${formatDurationPtBr(d.kycExpiredSinceSeconds)}.`,
    buildAction: () =>
      "Renove sua verificação cadastral junto ao compliance para reativar transferências.",
  },
  [ComplianceErrorCode.RECIPIENT_NOT_REGISTERED]: {
    code: ComplianceErrorCode.RECIPIENT_NOT_REGISTERED,
    id: "RECIPIENT_NOT_REGISTERED",
    bit: ComplianceFailureBit[ComplianceErrorCode.RECIPIENT_NOT_REGISTERED],
    bitHex: "0x0020",
    customErrorName: "RecipientNotRegistered",
    ruleName: "Regra 1D — Identidade do Destinatário",
    titlePtBr: "Carteira de destino não cadastrada",
    buildMessage: () =>
      "A carteira de destino não possui cadastro de verificação aprovado.",
    buildAction: () =>
      "Solicite que o destinatário conclua a verificação ou escolha outra carteira elegível.",
  },
  [ComplianceErrorCode.RECIPIENT_REVOKED]: {
    code: ComplianceErrorCode.RECIPIENT_REVOKED,
    id: "RECIPIENT_REVOKED",
    bit: ComplianceFailureBit[ComplianceErrorCode.RECIPIENT_REVOKED],
    bitHex: "0x0040",
    customErrorName: "RecipientRevoked",
    ruleName: "Regra 1E — Identidade do Destinatário",
    titlePtBr: "Carteira de destino revogada",
    buildMessage: () =>
      "O cadastro da carteira de destino foi revogado e não pode receber ativos.",
    buildAction: () =>
      "Utilize outra carteira de destino com cadastro ativo ou aguarde a regularização do destinatário.",
  },
  [ComplianceErrorCode.RECIPIENT_KYC_EXPIRED]: {
    code: ComplianceErrorCode.RECIPIENT_KYC_EXPIRED,
    id: "RECIPIENT_KYC_EXPIRED",
    bit: ComplianceFailureBit[ComplianceErrorCode.RECIPIENT_KYC_EXPIRED],
    bitHex: "0x0080",
    customErrorName: "RecipientKycExpired",
    ruleName: "Regra 1F — Expiração Automática do Destinatário",
    titlePtBr: "Cadastro do destinatário expirado",
    buildMessage: (d) => {
      const elapsed = d.recipientKycExpiredSinceSeconds ?? d.kycExpiredSinceSeconds;
      if (elapsed === 0n) {
        return "A validade do cadastro da carteira de destino expirou agora mesmo (menos de 1 minuto).";
      }
      return `A validade do cadastro da carteira de destino expirou há ${formatDurationPtBr(elapsed)}.`;
    },
    buildAction: () =>
      "Peça ao destinatário para renovar a verificação cadastral antes de repetir o envio.",
  },
  [ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED]: {
    code: ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED,
    id: "SENDER_JURISDICTION_BLOCKED",
    bit: ComplianceFailureBit[ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED],
    bitHex: "0x0100",
    customErrorName: "SenderJurisdictionBlocked",
    ruleName: "Regra 2A — Jurisdição do Remetente",
    titlePtBr: "Jurisdição do remetente bloqueada",
    buildMessage: (d) =>
      `A jurisdição cadastrada na sua carteira (${formatJurisdictionLabel(d.senderJurisdiction)}) não está autorizada para esta operação.`,
    buildAction: () =>
      "Verifique a política de jurisdições permitidas ou atualize sua residência fiscal junto ao compliance.",
  },
  [ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED]: {
    code: ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED,
    id: "RECIPIENT_JURISDICTION_BLOCKED",
    bit: ComplianceFailureBit[ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED],
    bitHex: "0x0200",
    customErrorName: "RecipientJurisdictionBlocked",
    ruleName: "Regra 2B — Jurisdição do Destinatário",
    titlePtBr: "Jurisdição do destinatário bloqueada",
    buildMessage: (d) =>
      `A jurisdição da carteira de destino (${formatJurisdictionLabel(d.recipientJurisdiction)}) não está autorizada a receber este ativo.`,
    buildAction: () =>
      "Selecione um destinatário vinculado a uma jurisdição permitida (ex.: Brasil, Portugal ou Alemanha).",
  },
  [ComplianceErrorCode.SENDER_LOCKUP_ACTIVE]: {
    code: ComplianceErrorCode.SENDER_LOCKUP_ACTIVE,
    id: "SENDER_LOCKUP_ACTIVE",
    bit: ComplianceFailureBit[ComplianceErrorCode.SENDER_LOCKUP_ACTIVE],
    bitHex: "0x0400",
    customErrorName: "SenderLockupActive",
    ruleName: "Regra 3 — Período de Carência",
    titlePtBr: "Período de carência ativo",
    buildMessage: () =>
      "Seus ativos ainda estão em período de carência obrigatória.",
    buildAction: (d) =>
      `Faltam ${formatDurationPtBr(d.lockupRemainingSeconds)} para encerrar sua carência.`,
  },
  [ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED]: {
    code: ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED,
    id: "CONCENTRATION_LIMIT_EXCEEDED",
    bit: ComplianceFailureBit[ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED],
    bitHex: "0x0800",
    customErrorName: "ConcentrationLimitExceeded",
    ruleName: "Regra 4 — Limite de Concentração",
    titlePtBr: "Limite de concentração excedido",
    buildMessage: (_d, opts) =>
      `O valor ultrapassa o teto de concentração de ${formatBpsPercentPtBr(opts.maxConcentrationBps)} do volume em circulação para a carteira de destino.`,
    buildAction: (d, opts) => {
      if (d.maxAllowedAmount <= 0n) {
        return `Esta carteira já atingiu o teto de concentração permitido e não pode receber novos ${opts.tokenSymbol} hoje.`;
      }
      const maxFormatted = formatTokenAmountPtBr(d.maxAllowedAmount, opts.decimals);
      return `Limite de concentração excedido: esta carteira pode receber no máximo ${maxFormatted} ${opts.tokenSymbol} hoje.`;
    },
  },
  [ComplianceErrorCode.RESERVE_ATTESTATION_INVALID]: {
    code: ComplianceErrorCode.RESERVE_ATTESTATION_INVALID,
    id: "RESERVE_ATTESTATION_INVALID",
    bit: ComplianceFailureBit[ComplianceErrorCode.RESERVE_ATTESTATION_INVALID],
    bitHex: "0x1000",
    customErrorName: "ReserveAttestationInvalid",
    ruleName: "Regra 5 — Prova de Lastro (Mint)",
    titlePtBr: "Prova de lastro inválida ou expirada",
    buildMessage: () =>
      "Nova emissão bloqueada: a prova de lastro em custódia está expirada ou insuficiente para cobrir o novo volume.",
    buildAction: () =>
      "Atualize a atestação de lastro no módulo ReserveAttestation antes de emitir novos tokens.",
  },
} as const;

// -----------------------------------------------------------------------------
// 4. Decodificação de Bitmask e Tradução Multi-Falha
// -----------------------------------------------------------------------------

/**
 * Decodifica um `uint16 failureMask` na lista ordenada (por prioridade) de códigos violados.
 */
export function decodeFailureMask(failureMask: number): NonZeroComplianceErrorCode[] {
  const active: NonZeroComplianceErrorCode[] = [];
  for (const code of ORDERED_COMPLIANCE_ERROR_CODES) {
    const bit = ComplianceFailureBit[code];
    if ((failureMask & bit) !== 0) {
      active.push(code);
    }
  }
  return active;
}

/**
 * Traduz um `ComplianceDiagnosis` (retorno de `simulateTransfer`) em mensagens acionáveis
 * em português claro, expondo tanto o erro primário quanto todas as falhas simultâneas.
 */
export function translateDiagnosis(
  diagnosis: ComplianceDiagnosis,
  options: TranslationOptions = {},
): TranslatedDiagnosis {
  const opts: Required<TranslationOptions> = { ...DEFAULT_OPTIONS, ...options };

  if (diagnosis.allowed && diagnosis.failureMask === 0) {
    const okDef = COMPLIANCE_ERROR_CATALOG[ComplianceErrorCode.OK];
    const okItem: TranslatedFailureItem = {
      code: okDef.code,
      id: okDef.id,
      bitHex: okDef.bitHex,
      customErrorName: null,
      ruleName: okDef.ruleName,
      titlePtBr: okDef.titlePtBr,
      messagePtBr: okDef.buildMessage(diagnosis, opts),
      actionPtBr: okDef.buildAction(diagnosis, opts),
    };
    return {
      allowed: true,
      primaryCode: ComplianceErrorCode.OK,
      failureMask: 0,
      failureMaskHex: "0x0000",
      primary: okItem,
      failures: [],
      hasMultipleFailures: false,
    };
  }

  const decodedCodes = decodeFailureMask(diagnosis.failureMask);
  const primaryCode = (
    decodedCodes.length > 0
      ? decodedCodes[0]
      : (diagnosis.primaryCode as ComplianceErrorCode)
  ) as ComplianceErrorCode;

  const codesToRender: ComplianceErrorCode[] =
    decodedCodes.length > 0 ? decodedCodes : [primaryCode];

  const failures: TranslatedFailureItem[] = codesToRender.map((code) => {
    const def =
      COMPLIANCE_ERROR_CATALOG[code] ??
      COMPLIANCE_ERROR_CATALOG[ComplianceErrorCode.OK];
    return {
      code: def.code,
      id: def.id,
      bitHex: def.bitHex,
      customErrorName: def.customErrorName,
      ruleName: def.ruleName,
      titlePtBr: def.titlePtBr,
      messagePtBr: def.buildMessage(diagnosis, opts),
      actionPtBr: def.buildAction(diagnosis, opts),
      ...(code === ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED
        ? { suggestedMaxAmount: diagnosis.maxAllowedAmount }
        : {}),
    };
  });

  return {
    allowed: false,
    primaryCode,
    failureMask: diagnosis.failureMask,
    failureMaskHex: toHexMask(diagnosis.failureMask),
    primary: failures[0],
    failures,
    hasMultipleFailures: failures.length > 1,
  };
}

// -----------------------------------------------------------------------------
// 5. Erros do Mercado Secundário e Tradutor de Custom Errors (viem)
// -----------------------------------------------------------------------------

export interface MarketErrorEntry {
  customErrorName: string;
  titlePtBr: string;
  messagePtBr: string;
  actionPtBr: string;
}

export const SECONDARY_MARKET_ERROR_CATALOG: Readonly<
  Record<string, MarketErrorEntry>
> = {
  OfferNotFound: {
    customErrorName: "OfferNotFound",
    titlePtBr: "Oferta não encontrada",
    messagePtBr: "A oferta selecionada não existe no livro.",
    actionPtBr: "Atualize a lista de ofertas disponíveis.",
  },
  OfferNotOpen: {
    customErrorName: "OfferNotOpen",
    titlePtBr: "Oferta indisponível",
    messagePtBr: "Esta oferta já foi liquidada, cancelada ou expirada.",
    actionPtBr: "Escolha outra oferta aberta para negociar.",
  },
  OfferExpired: {
    customErrorName: "OfferExpired",
    titlePtBr: "Oferta expirada",
    messagePtBr: "O prazo de validade desta oferta já se encerrou.",
    actionPtBr: "Crie uma nova oferta ou negocie outra oferta vigente.",
  },
  OfferNotYetExpired: {
    customErrorName: "OfferNotYetExpired",
    titlePtBr: "Oferta ainda vigente",
    messagePtBr:
      "Esta oferta ainda está dentro do prazo de validade e não pode ser expirada.",
    actionPtBr:
      "Aguarde o vencimento da oferta ou utilize o cancelamento pelo vendedor.",
  },
  BidNotFound: {
    customErrorName: "BidNotFound",
    titlePtBr: "Proposta não encontrada",
    messagePtBr: "A proposta informada não foi localizada.",
    actionPtBr: "Atualize o painel de propostas da oferta.",
  },
  BidNotOpen: {
    customErrorName: "BidNotOpen",
    titlePtBr: "Proposta indisponível",
    messagePtBr: "Esta proposta não está mais aberta para aceite.",
    actionPtBr: "Selecione outra proposta ativa.",
  },
  BidExpired: {
    customErrorName: "BidExpired",
    titlePtBr: "Proposta expirada",
    messagePtBr: "Esta proposta expirou e não pode mais ser aceita.",
    actionPtBr: "Solicite ou aguarde uma nova proposta do comprador.",
  },
  BidMismatchOffer: {
    customErrorName: "BidMismatchOffer",
    titlePtBr: "Proposta não corresponde à oferta",
    messagePtBr: "A proposta selecionada não pertence a esta oferta.",
    actionPtBr:
      "Recarregue a página e selecione uma proposta vinculada à oferta correta.",
  },
  SelfTradeNotAllowed: {
    customErrorName: "SelfTradeNotAllowed",
    titlePtBr: "Autonegociação bloqueada",
    messagePtBr: "Não é permitido enviar proposta para a própria oferta.",
    actionPtBr: "Utilize outra carteira aprovada para negociar.",
  },
  UnauthorizedMarketAction: {
    customErrorName: "UnauthorizedMarketAction",
    titlePtBr: "Ação não autorizada",
    messagePtBr:
      "Sua carteira não tem permissão para executar esta ação nesta oferta ou proposta.",
    actionPtBr: "Conecte a carteira titular da oferta ou proposta.",
  },
  InvalidExpiration: {
    customErrorName: "InvalidExpiration",
    titlePtBr: "Validade inválida",
    messagePtBr: "A data de expiração precisa estar no futuro.",
    actionPtBr: "Defina um prazo posterior ao horário atual.",
  },
  UnsupportedTokenPair: {
    customErrorName: "UnsupportedTokenPair",
    titlePtBr: "Par não suportado",
    messagePtBr: "Este par de ativos não está habilitado no mercado secundário.",
    actionPtBr: "Selecione um par regulado autorizado (ex.: EURt / USDt).",
  },
  BidBelowMinPrice: {
    customErrorName: "BidBelowMinPrice",
    titlePtBr: "Proposta abaixo do mínimo",
    messagePtBr:
      "O valor proposto está abaixo do preço mínimo definido pelo vendedor.",
    actionPtBr: "Envie um valor igual ou superior ao preço mínimo da oferta.",
  },
  InvalidFeeConfiguration: {
    customErrorName: "InvalidFeeConfiguration",
    titlePtBr: "Configuração de taxas inválida",
    messagePtBr: "Configuração de taxas inválida para o mercado secundário.",
    actionPtBr:
      "Informe percentuais em basis points dentro dos limites permitidos pela governança.",
  },
  InvalidAddress: {
    customErrorName: "InvalidAddress",
    titlePtBr: "Endereço inválido",
    messagePtBr: "Endereço inválido informado na operação.",
    actionPtBr: "Informe um endereço EVM válido diferente de 0x0000...0000.",
  },
  ZeroAmount: {
    customErrorName: "ZeroAmount",
    titlePtBr: "Quantidade ou valor nulo",
    messagePtBr: "A quantidade e o valor informados devem ser maiores que zero.",
    actionPtBr: "Informe um valor positivo (mínimo 0,000001).",
  },
} as const;

const CUSTOM_ERROR_TO_CODE: Readonly<Record<string, NonZeroComplianceErrorCode>> = {
  TokenPaused: ComplianceErrorCode.TOKEN_PAUSED,
  ZeroTransferAmount: ComplianceErrorCode.ZERO_AMOUNT,
  SenderNotRegistered: ComplianceErrorCode.SENDER_NOT_REGISTERED,
  SenderRevoked: ComplianceErrorCode.SENDER_REVOKED,
  SenderKycExpired: ComplianceErrorCode.SENDER_KYC_EXPIRED,
  RecipientNotRegistered: ComplianceErrorCode.RECIPIENT_NOT_REGISTERED,
  RecipientRevoked: ComplianceErrorCode.RECIPIENT_REVOKED,
  RecipientKycExpired: ComplianceErrorCode.RECIPIENT_KYC_EXPIRED,
  SenderJurisdictionBlocked: ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED,
  RecipientJurisdictionBlocked: ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED,
  SenderLockupActive: ComplianceErrorCode.SENDER_LOCKUP_ACTIVE,
  ConcentrationLimitExceeded: ComplianceErrorCode.CONCENTRATION_LIMIT_EXCEEDED,
  ReserveAttestationInvalid: ComplianceErrorCode.RESERVE_ATTESTATION_INVALID,
};

/**
 * Decodifica qualquer Custom Error retornado por um revert on-chain (ex.: Botão de Tentativa Direta)
 * em mensagem amigável e ação recomendada em português.
 */
export function translateCustomError(
  errorName: string,
  args: Record<string, unknown> = {},
  options: TranslationOptions = {},
): TranslatedFailureItem {
  const complianceCode = CUSTOM_ERROR_TO_CODE[errorName];
  if (complianceCode !== undefined) {
    const syntheticDiagnosis: ComplianceDiagnosis = {
      allowed: false,
      primaryCode: complianceCode,
      failureMask: ComplianceFailureBit[complianceCode],
      maxAllowedAmount:
        typeof args.maxAllowedAmount === "bigint" ? args.maxAllowedAmount : 0n,
      lockupRemainingSeconds:
        typeof args.remainingSeconds === "bigint" ? args.remainingSeconds : 0n,
      kycExpiredSinceSeconds:
        typeof args.expiredSinceSeconds === "bigint"
          ? args.expiredSinceSeconds
          : 0n,
      recipientKycExpiredSinceSeconds:
        complianceCode === ComplianceErrorCode.RECIPIENT_KYC_EXPIRED &&
        typeof args.expiredSinceSeconds === "bigint"
          ? args.expiredSinceSeconds
          : 0n,
      senderJurisdiction:
        complianceCode === ComplianceErrorCode.SENDER_JURISDICTION_BLOCKED &&
        typeof args.jurisdiction === "number"
          ? args.jurisdiction
          : undefined,
      recipientJurisdiction:
        complianceCode === ComplianceErrorCode.RECIPIENT_JURISDICTION_BLOCKED &&
        typeof args.jurisdiction === "number"
          ? args.jurisdiction
          : undefined,
    };
    return translateDiagnosis(syntheticDiagnosis, options).primary;
  }

  const marketErr = SECONDARY_MARKET_ERROR_CATALOG[errorName];
  if (marketErr) {
    return {
      code: ComplianceErrorCode.OK,
      id: marketErr.customErrorName,
      bitHex: "0x0000",
      customErrorName: marketErr.customErrorName,
      ruleName: "Mercado Secundário",
      titlePtBr: marketErr.titlePtBr,
      messagePtBr: marketErr.messagePtBr,
      actionPtBr: marketErr.actionPtBr,
    };
  }

  return {
    code: ComplianceErrorCode.OK,
    id: "UNKNOWN_CONTRACT_ERROR",
    bitHex: "0x0000",
    customErrorName: errorName || null,
    ruleName: "Contrato Inteligente",
    titlePtBr: "Operação recusada pelo contrato",
    messagePtBr:
      "A transação foi recusada pelas regras do contrato inteligente na rede.",
    actionPtBr:
      "Verifique os parâmetros informados e o status cadastral das carteiras antes de tentar novamente.",
  };
}

// -----------------------------------------------------------------------------
// 6. Espelho Determinístico do Modelo Econômico e Alerta de Proteção ao Vendedor
// -----------------------------------------------------------------------------

export const PriceBand = {
  ABAIXO_DO_PISO: "ABAIXO_DO_PISO",
  CORREDOR_GANHA_GANHA: "CORREDOR_GANHA_GANHA",
  ACIMA_DO_TETO: "ACIMA_DO_TETO",
} as const;

export type PriceBand = (typeof PriceBand)[keyof typeof PriceBand];

export interface ProposalEconomicsInput {
  /** Quantidade do ativo-base em unidades atômicas (6 casas, ex.: 30_000_000n = 30,00 EURt). */
  baseAmount: bigint;
  /** Cotação de tela unitária em moeda de cotação (6 casas, ex.: 1_100_000n = 1,10 USDt/EURt). */
  referencePricePerUnit: bigint;
  /** Preço bruto total proposto em moeda de cotação (6 casas, ex.: 32_340_000n = 32,34 USDt). */
  proposedGrossTotal: bigint;
  /** Segundos restantes até o vencimento (Dia 180). No Dia 30 = 150 * 86_400n. */
  remainingSecondsToMaturity: bigint;
  /** Símbolo da moeda de cotação para mensagens PT-BR (padrão: "USDt"). */
  quoteSymbol?: string;
  sellerFeeBps?: bigint;
  buyerFeeBps?: bigint;
  primaryFeeBps?: bigint;
}

export interface ProposalEconomicsResult {
  referenceValue: bigint;
  earlyExitPenaltyBps: bigint;
  earlyExitPenaltyAmount: bigint;
  directRedemptionNet: bigint;
  primaryTotalCost: bigint;
  sellerFloorPrice: bigint;
  buyerCeilingPrice: bigint;
  sellerFee: bigint;
  buyerFee: bigint;
  platformTotalFee: bigint;
  sellerNetProceeds: bigint;
  buyerTotalOutlay: bigint;
  sellerGainVsDirect: bigint;
  buyerGainVsPrimary: bigint;
  priceBand: PriceBand;
  corridorOpen: boolean;
  alertSeverity: "danger" | "success" | "warning";
  alertTitlePtBr: string;
  alertMessagePtBr: string;
}

/**
 * Calcula a penalidade proporcional linear em basis points (espelho exato do Solidity).
 * Dia 30 (150d restantes) = 500 bps (5,00%); Dia 105 (75d) = 250 bps (2,50%);
 * Dia 165 (15d) = 50 bps (0,50%); Dia 180 (0d) = 0 bps (0,00%).
 */
export function calculateEarlyExitPenaltyBps(
  remainingSecondsToMaturity: bigint,
): bigint {
  if (remainingSecondsToMaturity <= 0n) {
    return 0n;
  }
  const capped =
    remainingSecondsToMaturity > DEFAULT_ECONOMIC_PARAMS.earlyExitWindowSeconds
      ? DEFAULT_ECONOMIC_PARAMS.earlyExitWindowSeconds
      : remainingSecondsToMaturity;

  return (
    (DEFAULT_ECONOMIC_PARAMS.maxPenaltyBps * capped) /
    DEFAULT_ECONOMIC_PARAMS.earlyExitWindowSeconds
  );
}

/**
 * Avalia uma proposta no mercado secundário em aritmética inteira exata (`BigInt`, 6 casas decimais)
 * e gera o diagnóstico do Alerta de Proteção ao Vendedor (`ABAIXO_DO_PISO`, `CORREDOR_GANHA_GANHA`, `ACIMA_DO_TETO`).
 */
export function evaluateProposalEconomics(
  input: ProposalEconomicsInput,
): ProposalEconomicsResult {
  const quoteSymbol = input.quoteSymbol ?? "USDt";
  const sellerFeeBps = input.sellerFeeBps ?? DEFAULT_ECONOMIC_PARAMS.sellerFeeBps;
  const buyerFeeBps = input.buyerFeeBps ?? DEFAULT_ECONOMIC_PARAMS.buyerFeeBps;
  const primaryFeeBps =
    input.primaryFeeBps ?? DEFAULT_ECONOMIC_PARAMS.primaryFeeBps;

  const referenceValue =
    (input.baseAmount * input.referencePricePerUnit) / TOKEN_SCALE;
  const earlyExitPenaltyBps = calculateEarlyExitPenaltyBps(
    input.remainingSecondsToMaturity,
  );
  const earlyExitPenaltyAmount =
    (referenceValue * earlyExitPenaltyBps) / BPS_DENOMINATOR;
  const directRedemptionNet = referenceValue - earlyExitPenaltyAmount;

  const primaryFeeAmount = (referenceValue * primaryFeeBps) / BPS_DENOMINATOR;
  const primaryTotalCost = referenceValue + primaryFeeAmount;

  // P_min = ceil(R_liq * 10_000 / (10_000 - sellerFeeBps))
  const sellerKeepBps = BPS_DENOMINATOR - sellerFeeBps;
  const sellerFloorPrice =
    (directRedemptionNet * BPS_DENOMINATOR + (sellerKeepBps - 1n)) /
    sellerKeepBps;

  // Fórmula geral: P_max = floor(C_primario * 10_000 / (10_000 + buyerFeeBps))
  // Válida mesmo se primaryFeeBps e buyerFeeBps forem alterados de forma independente;
  // nos padrões (50 bps e 50 bps), resulta em 33_000_000 (33,000000 USDt == V_ref).
  const buyerCeilingPrice =
    (primaryTotalCost * BPS_DENOMINATOR) / (BPS_DENOMINATOR + buyerFeeBps);

  const sellerFee = (input.proposedGrossTotal * sellerFeeBps) / BPS_DENOMINATOR;
  const buyerFee = (input.proposedGrossTotal * buyerFeeBps) / BPS_DENOMINATOR;
  const platformTotalFee = sellerFee + buyerFee;

  const sellerNetProceeds = input.proposedGrossTotal - sellerFee;
  const buyerTotalOutlay = input.proposedGrossTotal + buyerFee;

  const sellerGainVsDirect = sellerNetProceeds - directRedemptionNet;
  const buyerGainVsPrimary = primaryTotalCost - buyerTotalOutlay;

  const corridorOpen = sellerFloorPrice <= buyerCeilingPrice;

  let priceBand: PriceBand;
  let alertSeverity: "danger" | "success" | "warning";
  let alertTitlePtBr: string;
  let alertMessagePtBr: string;

  // Precedência: proteção ao vendedor vem primeiro (inclusive quando corredor inverte nos dias 166..180).
  if (
    input.proposedGrossTotal < sellerFloorPrice ||
    sellerNetProceeds < directRedemptionNet
  ) {
    priceBand = PriceBand.ABAIXO_DO_PISO;
    alertSeverity = "danger";
    alertTitlePtBr = "Alerta de Proteção ao Vendedor: proposta abaixo do piso";
    const lossFormatted = formatTokenAmountPtBr(
      directRedemptionNet - sellerNetProceeds,
    );
    alertMessagePtBr = `Você receberia ${formatTokenAmountPtBr(sellerNetProceeds)} ${quoteSymbol} líquidos — ou seja, ${lossFormatted} ${quoteSymbol} a menos do que no resgate direto com a estrutura hoje (${formatTokenAmountPtBr(directRedemptionNet)} ${quoteSymbol}, penalidade de ${formatBpsPercentPtBr(earlyExitPenaltyBps)}).`;
  } else if (
    input.proposedGrossTotal > buyerCeilingPrice ||
    buyerTotalOutlay > primaryTotalCost
  ) {
    priceBand = PriceBand.ACIMA_DO_TETO;
    alertSeverity = "warning";
    alertTitlePtBr = "Aviso ao Comprador: mercado primário está mais barato";
    const extraFormatted = formatTokenAmountPtBr(
      buyerTotalOutlay - primaryTotalCost,
    );
    alertMessagePtBr = `O comprador pagaria ${formatTokenAmountPtBr(buyerTotalOutlay)} ${quoteSymbol} no total — ou seja, ${extraFormatted} ${quoteSymbol} a mais do que emitir direto no mercado primário (${formatTokenAmountPtBr(primaryTotalCost)} ${quoteSymbol}).`;
  } else {
    priceBand = PriceBand.CORREDOR_GANHA_GANHA;
    alertSeverity = "success";
    alertTitlePtBr = "Corredor Ganha-Ganha";
    alertMessagePtBr = `Proposta vantajosa para ambos: o vendedor ganha +${formatTokenAmountPtBr(sellerGainVsDirect)} ${quoteSymbol} acima do resgate direto e o comprador economiza +${formatTokenAmountPtBr(buyerGainVsPrimary)} ${quoteSymbol} frente ao mercado primário.`;
  }

  return {
    referenceValue,
    earlyExitPenaltyBps,
    earlyExitPenaltyAmount,
    directRedemptionNet,
    primaryTotalCost,
    sellerFloorPrice,
    buyerCeilingPrice,
    sellerFee,
    buyerFee,
    platformTotalFee,
    sellerNetProceeds,
    buyerTotalOutlay,
    sellerGainVsDirect,
    buyerGainVsPrimary,
    priceBand,
    corridorOpen,
    alertSeverity,
    alertTitlePtBr,
    alertMessagePtBr,
  };
}
