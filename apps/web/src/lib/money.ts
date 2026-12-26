/**
 * Money in minor units, kept free of browser-only imports so it is testable in bun test.
 * Currencies with no fraction (JPY, KRW) have currencyDigits 0 and take whole amounts only.
 */

const ZERO_DECIMAL = new Set(["bif", "clp", "djf", "gnf", "jpy", "kmf", "krw", "mga", "pyg", "rwf", "ugx", "vnd", "vuv", "xaf", "xof", "xpf"]);

export const currencyDigits = (currency: string) => (ZERO_DECIMAL.has(currency.toLowerCase()) ? 0 : 2);

/** Minor units → "49.00" for an input; zero-decimal currencies (JPY, KRW) have no fraction. */
export const toMajor = (amount: number, currency: string) => (amount / 10 ** currencyDigits(currency)).toFixed(currencyDigits(currency));

/** "49" or "49.5" → minor units; null when not a positive amount, and null for a fractional zero-decimal amount. */
export function toMinor(text: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const pattern = digits === 0 ? /^\d+$/ : new RegExp(`^\\d+(?:\\.\\d{1,${digits}})?$`);
  const t = text.trim();
  if (!pattern.test(t)) return null;
  const n = Math.round(Number(t) * 10 ** digits);
  return n > 0 ? n : null;
}
