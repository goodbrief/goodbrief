import { expect, it } from "vitest";
import { coerce } from "./coerce.js";
import type { Locale } from "./types.js";

it.each<[Locale, string, number]>([
  ["de-CH", "1’234.50", 1234.5], ["de-CH", "-1'234", -1234],
  ["de-DE", "1.234,50", 1234.5], ["en-US", "+1,234.50", 1234.5],
  ["fr-CH", "1\u202f234,50", 1234.5], ["fr-CH", "1'234.50", 1234.5],
])("coerces %s numbers and money from %s", (locale, s, amount) => {
  expect(coerce({ name: "n", type: "number", locale }, s)).toBe(amount);
  expect(coerce({ name: "price", type: "money", locale, currency: "CHF" }, s + " CHF")).toEqual({ amount, currency: "CHF" });
});

it.each(["12,34", "1.2.3", "1,00,000", "1e2", "Infinity", "0x10", "4 EUR", "9007199254740992"])(
  "rejects malformed or out-of-range numeric input %s", s => expect(coerce({ name: "n", type: "number" }, s)).toBeUndefined());

it("coerces calendar dates, exact enums and safe integers", () => {
  const date = (s: string) => coerce({ name: "d", type: "date" }, s);
  expect(date("2024-02-29")).toBe("2024-02-29");
  expect(date("29.02.2024")).toBe("2024-02-29");
  for (const s of ["31.04.2024", "29.02.2023", "01/02/24", "0000-13-00"]) expect(date(s)).toBeUndefined();
  expect(coerce({ name: "n", type: "integer" }, "1.5")).toBeUndefined();
  expect(coerce({ name: "n", type: "integer" }, "-42")).toBe(-42);
  expect(coerce({ name: "c", type: "enum", values: ["open"] }, "OPEN")).toBeUndefined();
  expect(coerce({ name: "c", type: "enum", values: ["open"] }, "open")).toBe("open");
});

it("accepts Swiss whole prices in both extracted and derived money fields", () => {
  const price = { name: "price", type: "money", locale: "de-CH", currency: "CHF" } as const;
  for (const label of ["CHF 1\u202f234.—", "1'234.- CHF", "1’234.– CHF"]) {
    expect(coerce(price, label)).toEqual({ amount: 1234, currency: "CHF" });
  }
  expect(coerce({ ...price, type: "number" }, "123.-")).toBeUndefined();
});

it("preserves French Swiss mixed-width grouping and accepts a narrow currency gap", () => {
  const price = { name: "price", type: "money", locale: "fr-CH", currency: "CHF" } as const;
  expect(coerce(price, "CHF 1 234\u202f567,50")).toEqual({ amount: 1234567.5, currency: "CHF" });
  expect(coerce({ ...price, locale: "de-CH" }, "1'234.–\u202fCHF")).toEqual({ amount: 1234, currency: "CHF" });
});
