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
