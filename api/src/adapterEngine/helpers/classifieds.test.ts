import { describe, expect, it } from "vitest";
import { runDefinitionPreview, validateDefinition } from "../index.js";
import type { Definition, Field } from "../types.js";
import { bucketFloor, datePart, malformed, moneyAmount, monthYear, parseMoney, parseQuantity, titleTruncated } from "./classifieds.js";
import { observedChange } from "./observations.js";
import { expectedCards } from "./reconcile.js";
import { ratio } from "./records.js";
import { euroClass, specLine } from "./specLine.js";
import type { Params } from "./types.js";

const money: Params["parseMoney"] = { field: "s", locale: "de-DE", currency: "EUR", symbols: ["€"],
  qualifiers: ["Preis auf Anfrage", "VB", "Brutto", "Netto"] };
describe("literal currency and unit grammars", () => {
  it.each([
    ["7.321,70 €", 7321.7, undefined], ["EUR 100", 100, undefined], ["€90", 90, undefined],
    ["7.321,70 € VB", 7321.7, "VB"], ["VB 900 EUR", 900, "VB"], ["190 € Netto", 190, "Netto"],
    ["Preis auf Anfrage", null, "Preis auf Anfrage"], ["VB", null, "VB"],
  ])("reads amount and qualifier from %s", (s, amount, qualifier) => {
    expect(parseMoney(money, { s })).toEqual({ amount, currency: "EUR", ...(qualifier ? { qualifier } : {}) });
  });
  it.each(["12.34 €", "12 GBP", "€10 EUR", "10 € maybe", "VB 12 € VB", "12e2 €", "12--", "-35 €"])(
    "rejects the entire malformed price %s", s => expect(parseMoney(money, { s })).toBe(malformed));
  it("projects comparable prices and preserves valid zero", () => {
    const p = { field: "price", currency: "EUR" };
    const price = { amount: 0, currency: "EUR" };
    expect(moneyAmount(p, { price })).toBe(0);
    expect(moneyAmount(p, { price: { ...price, qualifier: "VB" } })).toBeNull();
    expect(moneyAmount(p, { price: { ...price, currency: "USD" } })).toBeNull();
    expect(moneyAmount(p, {})).toBeNull();
  });
  it.each([
    ["1.234,5 km", 1234.5], ["100km", 100], ["1.23 km", malformed], ["23 km/h", malformed],
    ["23 kW", malformed], ["km", malformed], ["-1 km", malformed],
  ])("requires the configured unit and locale in %s", (s, expected) => {
    expect(parseQuantity({ field: "s", locale: "de-DE", unit: "km" }, { s })).toBe(expected);
  });
});

it("splits decimal commas and binds each number to its own unit", () => {
  const s = "04/2039, 11.327 km, 233 kW (317 PS), Elektro, 7,3 l/100 km (komb.), 173 g CO₂/km (komb.), Euro 6d";
  const parts = { registration: "04/2039", km: 11327, powerKW: 233, powerPS: 317, fuel: "Elektro",
    consumption: 7.3, co2: 173, emissionClass: "Euro 6d" };
  for (const part of Object.keys(parts) as Params["specLine"]["part"][]) {
    expect(specLine({ field: "s", part }, { s })).toBe(parts[part]);
  }
  const power = (s: string) => specLine({ field: "s", part: "powerPS" }, { s });
  expect(power("233 kW")).toBeNull();
  for (const bad of ["2,1,5 PS", "12 kW (99 hp)", "3 PS, 9 PS", "99 PS, unknown", Array(17).fill("Diesel").join(";")]) {
    expect(power(bad)).toBe(malformed);
  }
  expect(specLine({ field: "s", part: "emissionClass" }, { s: "CO₂-Klasse F (komb.)" })).toBe("CO₂-Klasse F (komb.)");
});

it("keeps month precision and the complete literal title", () => {
  const p: Params["monthYear"] = { field: "s", precision: "month", prefix: "EZ" };
  for (const s of ["EZ 9/2037", "09/2037"]) expect(monthYear(p, { s })).toBe("2037-09");
  for (const s of ["0/2037", "13/2037", "09/37", "09/2037?", "X 9/2037"]) expect(monthYear(p, { s })).toBe(malformed);
  expect(monthYear({ ...p, formats: ["MM/YYYY"] }, { s: "9/2037" })).toBe(malformed);
  expect(monthYear({ ...p, formats: ["M/YYYY"] }, { s: "12/2037" })).toBe("2037-12");
  expect(datePart({ field: "s", part: "year" }, { s: "2037-09" })).toBe(2037);
  for (const s of ["Example...", " Example… "]) expect(titleTruncated({ field: "s" }, { s })).toBe(true);
  expect(titleTruncated({ field: "s" }, { s: "A... B" })).toBe(false);
});

it("computes scalar buckets and decimal ratios while preserving the old zero default", () => {
  expect(bucketFloor({ field: "n", size: 10000 }, { n: 31237 })).toBe(30000);
  expect(bucketFloor({ field: "n", size: 10 }, { n: -1 })).toBe(-10);
  const p: Params["ratio"] = { numerator: "n", denominator: "d", decimals: 2, zero: "null" };
  expect(ratio(p, { n: 8, d: 3 })).toBe(2.67);
  expect(ratio(p, { n: 0, d: 3 })).toBe(0);
  expect(ratio(p, { n: 8, d: 0 })).toBeNull();
  expect(ratio({ numerator: "n", denominator: "d", rounding: "round" }, { n: 0, d: 3 })).toBeNull();
});

it("reads only a bounded leading integer token", () => {
  expect(expectedCards("  21 cards")).toBe(21);
  expect(expectedCards("0")).toBe(0);
  expect(expectedCards("weekly 3")).toBeUndefined();
  for (const s of ["1.5 cards", "2x", "9".repeat(20)]) expect(expectedCards(s)).toBe("invalid");
});

const fields: Field[] = [{ name: "listing", type: "text" }, { name: "observedAt", type: "text" }, { name: "amount", type: "number" }];
const base: Definition = { schemaVersion: 1, name: "Observations", kind: "newsletter", match: { subjectContains: "Sample" },
  fields, extract: { json: { items: "$[*]", columns: fields.map(f => ({ field: f.name, path: "$." + f.name })) } },
  identity: { fields: ["listing"] } };
const mail = { kind: "newsletter", sender: "fixture@alerts.example.com", subject: "Sample" } as const;

it("computes current inventory and dated price changes for supplied listing keys", () => {
  const change = { helper: "observedChange", params: { field: "amount", listingField: "listing", dateField: "observedAt" } } as const;
  const median = { helper: "median", params: { field: "amount", variant: "mean" } };
  const monthly = { helper: "groupByPeriod", params: { dateField: "observedAt", period: "month", zone: "UTC" } };
  const statistics = [
    { name: "current", population: "latestPerListing", pipeline: [median] },
    { name: "observed", population: "observations", pipeline: [monthly, median] },
    { name: "direction", population: "observations", pipeline: [monthly, median, { helper: "trendDirection", params: {} }] },
    { name: "change", population: "observations", pipeline: [{ helper: "groupByField", params: { field: "listing" } }, change] },
  ];
  const latest = { listing: "A", observedAt: "2040-02-02", amount: 10 };
  const older = { ...latest, observedAt: "2040-01-01", amount: 40 };
  const other = { ...older, listing: "B", amount: 20 };
  const run = runDefinitionPreview({ ...base, view: { statistics } }, { ...mail, body: JSON.stringify([latest, older, other]) });
  expect(run.items).toEqual([older, other]);
  expect(run.statistics).toEqual({ current: 15, observed: [{ key: "2040-01", value: 30 }, { key: "2040-02", value: 10 }],
    direction: "down", change: [{ key: "A", value: -30 }, { key: "B", value: null }] });
  expect(observedChange(change.params, [latest, other])).toBeNull();
  expect(observedChange(change.params, [latest, older, { ...older, amount: 35 }])).toBeNull();
});

it("uses the same normalized listing identity for latest and legacy populations", () => {
  const pipeline = [{ helper: "count", params: {} }];
  const definition = { ...base, view: { statistics: [{ name: "inventory", population: "latestPerListing", pipeline }] } };
  const body = JSON.stringify([{ listing: "A  B" }, { listing: "A B" }]);
  const run = runDefinitionPreview(definition, { ...mail, body });
  expect(run.items).toHaveLength(1);
  expect(run.statistics.inventory).toBe(1);
});

it("bounds malformed-value warnings and checks helper types before reading a row", () => {
  const def: Definition = { ...base, fields: [...fields, { name: "distance", type: "number",
    derive: { helper: "parseQuantity", params: { field: "listing", unit: "km", locale: "de-DE" } } }] };
  const body = JSON.stringify(Array.from({ length: 45 }, (_, i) => ({ listing: "bad-" + i })));
  const run = runDefinitionPreview(def, { ...mail, body });
  expect(run.warnings).toHaveLength(33);
  expect(run.warnings[0]).toBe("Item 0: invalid field distance");
  expect(run.warnings.at(-1)).toBe("Additional field warnings omitted");
  const change = (helper: string, params: object, type = "number") => ({ ...base, fields: [...fields,
    { name: "result", type, derive: { helper, params } }] });
  for (const value of [
    change("parseQuantity", { field: "amount", locale: "de-DE", unit: "km" }),
    change("bucketFloor", { field: "amount", size: 0 }),
    change("moneyAmount", { field: "amount", currency: "EUR" }),
    change("titleTruncated", { field: "listing" }, "integer"),
    change("specLine", { field: "listing", part: "function" }),
    change("euroClass", { field: "listing" }, "integer"),
    change("euroClass", { field: "amount" }, "text"),
    change("euroClass", { field: "listing", pattern: ".*" }, "text"),
    change("ratio", { numerator: "amount", denominator: "amount", decimals: 9 }),
    change("ratio", { numerator: "amount", denominator: "amount", zero: "infinity" }),
    { ...base, view: { statistics: [{ name: "x", population: "all", pipeline: [{ helper: "count", params: {} }] }] } },
  ]) expect(() => validateDefinition(value)).toThrow();
});

it("normalizes complete Euro labels and preserves the full spec token", () => {
  for (const [label, short] of [
    ["Schadstoffklasse Euro 6d", "Euro 6d"], ["EURO\u202f6D\u2011temp", "Euro 6d-TEMP"],
    ["Euro   5", "Euro 5"], [" Euro6 ", "Euro 6"], ["Euro 6d - TEMP", "Euro 6d-TEMP"],
  ]) {
    expect(euroClass(label)).toBe(short);
    expect(specLine({ field: "s", part: "emissionClass" }, { s: "Diesel, " + label })).toBe(label.trim());
  }
  for (const value of [undefined, "", "CO₂-Klasse F (komb.)", "Euro 60", "Euro 6d-other", "<b>Euro 6d</b>", "x".repeat(4097)]) {
    expect(euroClass(value)).toBeNull();
  }
});
