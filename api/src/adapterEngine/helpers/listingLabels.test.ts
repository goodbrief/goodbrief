import { expect, it } from "vitest";
import { parseMoney, parseQuantity, malformed } from "./classifieds.js";
import { postalAddress, tokenMapper } from "./listingLabels.js";
import { validateDefinition } from "../validate.js";
import alert from "../examples/listing-alert.definition.json" with { type: "json" };

const address = (value?: string) => (["street", "postcode", "locality"] as const).map(part =>
  postalAddress({ field: "value", part, postcodeDigits: 5 }, { value }));

it.each(["\n", "\r\n", "\r", "\u2028", "\u2029"])("keeps street commas when the line break is %j", separator => {
  expect(address("12 Example Lane, Building B" + separator + "01234 Exampleton"))
    .toEqual(["12 Example Lane, Building B", "01234", "Exampleton"]);
});

it("uses only nonempty lines when a postal label contains a line break", () => {
  expect(address("  Example's Lane-B  \n  \n01234 Exampleton  ")).toEqual(["Example's Lane-B", "01234", "Exampleton"]);
  expect(address("\n01234 Exampleton, West\n")).toEqual([null, "01234", "Exampleton, West"]);
  expect(address("01234 Exampleton")).toEqual([null, "01234", "Exampleton"]);
});

it("keeps postal zeroes and rejects malformed, ambiguous or oversized labels", () => {
  for (const sep of [",", "\n", "\r\n"]) expect(address("Lane 1" + sep + " 01234 Étang")).toEqual(["Lane 1", "01234", "Étang"]);
  expect(address("01234 Étang")).toEqual([null, "01234", "Étang"]);
  for (const bad of [undefined, "", "Street only", "1234 Place", "12345", "12a34 Place", "1, 2, 01234 Place",
    ",,,", "\r\n\u2029", "Lane 1\nBuilding B\n01234 Exampleton", "Lane 1<br/>01234 Exampleton", "01234 123",
    "01234 <b>Place</b>", "01234 " + "ü".repeat(4096)]) expect(address(bad)).toEqual([null, null, null]);
});

it("maps Unicode words in configured priority order", () => {
  const read = tokenMapper({ field: "s", table: [{ from: "café", to: "buy" }, { from: "rent", to: "rent" }] });
  expect(read({ s: "rent — CAFE\u0301!" })).toBe("buy");
  expect(read({ s: "(ReNt)" })).toBe("rent");
  for (const s of [undefined, "", "renting", "𐐀rent", "café_2", "rent\u0301", "<b>other</b>", " ".repeat(4097) + "rent"])
    expect(read({ s })).toBeNull();
});

it("accepts whole-currency suffixes, strict grouping and qualifiers", () => {
  const p = { field: "s", locale: "de-CH", currency: "CHF", qualifiers: ["On request"] } as const;
  const read = (s?: string) => parseMoney({ ...p, qualifiers: [...p.qualifiers] }, { s });
  for (const s of ["CHF 1'250'000.–", "1’250’000.- CHF", "1\u202f250\u202f000.— CHF"])
    expect(read(s)).toEqual({ amount: 1250000, currency: "CHF" });
  expect(read("On request")).toEqual({ amount: null, currency: "CHF", qualifier: "On request" });
  expect(read()).toBeNull();
  for (const s of ["", "1'25'000.–", "2.2.-", "CHF 22 USD", "<b>1</b>", "9".repeat(5000)]) expect(read(s)).toBe(malformed);
});

it("requires the complete labelled measurement, including overlapping literal room words", () => {
  const read = (s: string, unit: "rooms" | "squareMetres") =>
    parseQuantity({ field: "s", locale: "de-CH", unit, words: unit === "rooms" ? ["rooms", "bedrooms", "Zi.", "Zimmer"] : undefined }, { s });
  for (const s of ["3.5 rooms", "3,5 Zimmer", "3½ Zi.", "3.5 bedrooms"]) expect(read(s, "rooms")).toBe(3.5);
  for (const s of ["42 m²", "42m2", "42 qm"]) expect(read(s, "squareMetres")).toBe(42);
  expect(read(undefined, "rooms")).toBeNull();
  for (const s of ["", "3.5", "3,5,0 rooms", "⅓ Zi.", "3½foo rooms", "<b>3</b> rooms", "1".repeat(4097) + " rooms"])
    expect(read(s, "rooms")).toBe(malformed);
});

it("rejects incompatible field types, unknown enum targets and incomplete helper policies", () => {
  for (const [name, params] of [["street", { postcodeDigits: 0 }], ["rooms", { words: [] }],
    ["rooms", { words: [""] }], ["area", { words: ["xx"] }], ["transaction", { table: [{ from: "buy", to: "unknown" }] }]] as const) {
    const fields = alert.fields.map(f => f.name === name ? { ...f, derive: { ...f.derive, params: { ...f.derive.params, ...params } } } : f);
    expect(() => validateDefinition({ ...alert, fields })).toThrow();
  }
});

it("treats punctuated and multiword enum tokens as literals with Unicode word boundaries", () => {
  const table = [{ from: "for sale", to: "buy" }, { from: "r+", to: "rent" }];
  const fields = alert.fields.map(f => f.name === "transaction" ? { ...f, derive: { helper: "mapToken", params: { field: "subject", table } } } : f);
  expect(() => validateDefinition({ ...alert, fields })).not.toThrow();
  const read = tokenMapper({ field: "s", table });
  expect(read({ s: "Up FOR SALE!" })).toBe("buy");
  expect(read({ s: "(R+)" })).toBe("rent");
  expect(read({ s: "𐐀for sale٢ or rr" })).toBeNull();
});

it("recognizes Unicode line boundaries without consuming a locality as a street", () => {
  expect(postalAddress({ field: "s", part: "street", postcodeDigits: 4 }, { s: "Sample Lane\u20280123 Étoile" })).toBe("Sample Lane");
});
