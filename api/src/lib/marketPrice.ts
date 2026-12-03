/** Recap prices: index points have no currency; FX pairs define their units. */
export function formatMarketPrice(price: number, currency: string, symbol: string, instrumentType?: string): string {
  if (!Number.isFinite(price)) return "—";
  const fx = instrumentType === "CURRENCY" || symbol.endsWith("=X");
  const index = instrumentType === "INDEX" || symbol.startsWith("^");
  const digits = fx ? 4 : 2;
  const number = price.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (fx || index || !currency) return number;
  // Provider pence units must not silently turn into pounds. Preserve unknown
  // units rather than guessing a currency or changing the numerical scale.
  if (!/^[A-Z]{3}$/.test(currency)) return `${number} ${currency}`;
  return price.toLocaleString("en-US", { style: "currency", currency,
    minimumFractionDigits: digits, maximumFractionDigits: digits });
}
