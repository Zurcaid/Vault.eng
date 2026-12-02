import { TOKEN_DECIMALS, formatTokenAmountPtBr } from "@rwa/shared";

/**
 * Converte uma string numérica digitada pelo usuário (pt-BR ou en-US) em unidades atômicas (`bigint`, 6 casas).
 * Exemplos aceitos: `"320,000001"`, `"320.000001"`, `"1.680,50"`, `"500"`, `"0,000001"`.
 * Retorna `null` para entradas inválidas, negativas ou com mais de `decimals` casas decimais.
 */
export function parseTokenAmount(
  raw: string,
  decimals: number = TOKEN_DECIMALS,
): bigint | null {
  const trimmed = raw.trim().replace(/\s+/g, "");
  if (!trimmed) return null;

  let normalized = trimmed;
  const hasComma = normalized.includes(",");
  const hasDot = normalized.includes(".");

  if (hasComma && hasDot) {
    const lastComma = normalized.lastIndexOf(",");
    const lastDot = normalized.lastIndexOf(".");
    if (lastComma > lastDot) {
      // Formato pt-BR: 1.234,56 -> 1234.56
      normalized = normalized.replace(/\./g, "").replace(",", ".");
    } else {
      // Formato en-US: 1,234.56 -> 1234.56
      normalized = normalized.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = normalized.split(",");
    if (parts.length > 2) return null;
    normalized = normalized.replace(",", ".");
  } else if (hasDot) {
    const parts = normalized.split(".");
    if (parts.length > 2) return null;
  }

  if (!/^\d+(\.\d+)?$/.test(normalized)) {
    return null;
  }

  const [intPart, fracPart = ""] = normalized.split(".");
  if (fracPart.length > decimals) {
    return null;
  }

  const paddedFrac = fracPart.padEnd(decimals, "0");
  const scale = 10n ** BigInt(decimals);
  return BigInt(intPart) * scale + BigInt(paddedFrac || "0");
}

/**
 * Formata unidades atômicas (`bigint`) em pt-BR preservando até 6 casas decimais quando houver fração
 * (ex.: `320,000001`), ou 2 casas quando redondo (ex.: `320,00`).
 */
export function formatTokenAmount(
  amount: bigint | null | undefined,
  decimals: number = TOKEN_DECIMALS,
): string {
  if (amount === null || amount === undefined) {
    return "—";
  }
  return formatTokenAmountPtBr(amount, decimals);
}

/**
 * Formata valor com sinal explícito (`+` / `-`) para ganhos/perdas econômicas.
 */
export function formatSignedTokenAmount(
  amount: bigint | null | undefined,
  decimals: number = TOKEN_DECIMALS,
): string {
  if (amount === null || amount === undefined) {
    return "—";
  }
  if (amount > 0n) {
    return `+${formatTokenAmountPtBr(amount, decimals)}`;
  }
  return formatTokenAmountPtBr(amount, decimals);
}

/**
 * Formata um `bigint` para preenchimento direto em campos `<input>` no padrão pt-BR sem separador de milhar
 * (ex.: `320000001n` -> `"320,000001"`, `320000000n` -> `"320"`).
 */
export function formatTokenInput(
  amount: bigint,
  decimals: number = TOKEN_DECIMALS,
): string {
  const isNegative = amount < 0n;
  const abs = isNegative ? -amount : amount;
  const scale = 10n ** BigInt(decimals);
  const intPart = abs / scale;
  const fracPart = abs % scale;
  if (fracPart === 0n) {
    return `${isNegative ? "-" : ""}${intPart.toString()}`;
  }
  const trimmedFrac = fracPart
    .toString()
    .padStart(decimals, "0")
    .replace(/0+$/, "");
  return `${isNegative ? "-" : ""}${intPart.toString()},${trimmedFrac}`;
}

/**
 * Encurta endereços EVM (`0x1234...abcd`).
 */
export function shortenAddress(
  address: string | null | undefined,
  head = 6,
  tail = 4,
): string {
  if (!address) return "—";
  if (address.length <= head + tail + 2) return address;
  return `${address.slice(0, head)}...${address.slice(-tail)}`;
}

/**
 * Encurta hashes de transação (`0x12345678...abcdef`).
 */
export function shortenHash(hash: string | null | undefined): string {
  return shortenAddress(hash, 10, 6);
}

/**
 * Formata timestamps Unix (segundos) em data/hora legível pt-BR.
 */
export function formatTimestampPtBr(
  unixSeconds: bigint | number | null | undefined,
  timeZone: string = "America/Sao_Paulo",
): string {
  if (unixSeconds === null || unixSeconds === undefined) return "—";
  const secs = typeof unixSeconds === "bigint" ? Number(unixSeconds) : unixSeconds;
  if (!Number.isFinite(secs) || secs <= 0) return "—";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone,
    }).format(new Date(secs * 1000));
  } catch {
    return new Date(secs * 1000).toISOString();
  }
}
