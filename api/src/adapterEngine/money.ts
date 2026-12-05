import type { Money } from "./types.js";

// Read the same JSON shape at extraction, storage and reader boundaries.
export function readMoney(raw: unknown): Money | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const value = raw as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(value, "amount") || !Object.prototype.hasOwnProperty.call(value, "currency") ||
      Object.keys(value).some(k => k !== "amount" && k !== "currency" && k !== "qualifier")) return;
  const { amount, currency } = value;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) return;
  if (amount !== null && (typeof amount !== "number" || !Number.isFinite(amount) || Math.abs(amount) > Number.MAX_SAFE_INTEGER)) return;
  const money: Money = { amount: typeof amount === "number" ? amount : null, currency };
  if (Object.prototype.hasOwnProperty.call(value, "qualifier")) {
    const q = value.qualifier;
    if (typeof q !== "string" || !q || q.length > 96 || q !== q.trim() || Array.from(q).length > 48 || /\p{Cc}/u.test(q)) return;
    money.qualifier = q;
  }
  return money;
}

export function displayMoney({ amount, currency, qualifier }: Money) {
  if (amount === null) return qualifier ?? "";
  return qualifier ? `${amount} ${currency} ${qualifier}` : `${amount} ${currency}`;
}
