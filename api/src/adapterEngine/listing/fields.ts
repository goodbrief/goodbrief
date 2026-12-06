import type { Value } from "../types.js";
import { displayMoney } from "../money.js";

export type ListingFields = Record<string, string | number | { amount: number; currency: string }>;

// C5 consumes scalar display values. Keep typed cursors independent of this projection.
export function listingFields(fields: Record<string, Value>): ListingFields {
  const result: ListingFields = Object.create(null);
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === "string" || typeof value === "number") result[name] = value;
    else if (typeof value === "boolean") result[name] = String(value);
    else if (value && !Array.isArray(value)) {
      const { amount, currency, qualifier } = value;
      if (qualifier) result[name] = displayMoney(value);
      else if (amount !== null) result[name] = { amount, currency };
    }
  }
  return result;
}

export function listingCardFields(fields: Record<string, Value>, price?: string): Record<string, Value> {
  const row: Record<string, Value> = listingFields(fields);
  if (price && fields[price] != null) row[price] = fields[price];
  return row;
}
