import { expect, it } from "vitest";
import { computeListingView, runDefinitionPreview, validateDefinition } from "../index.js";
import type { Row } from "../helpers/types.js";
import type { Definition, Field } from "../types.js";
import type { ListingDefinition, ListingState, Metric, PeriodStep } from "./types.js";
import type { Ref } from "../helpers/types.js";

const group: PeriodStep = { helper: "groupByPeriod", params: { dateField: "listed", period: "month", dropFirst: true } };
const median: Ref<"median"> = { helper: "median", params: { field: "price", variant: "mean" } };
const metrics: Ref<Metric>[] = [{ helper: "count", params: {} }, median, { helper: "mean", params: { field: "price" } },
  { helper: "min", params: { field: "price" } }, { helper: "max", params: { field: "price" } }];
const measures = metrics.map(step => ({ label: step.helper, step }));
const view: ListingDefinition = {
  version: 1, label: "Classifieds", icon: "tag",
  card: { title: "title", subtitle: "listed", price: "price", badges: ["category"], link: "link", image: "image" },
  filters: [
    { name: "category", label: "Category", kind: "enum", step: { helper: "groupByField", params: { field: "category" } } },
    { name: "price", label: "Price", kind: "range", step: { helper: "plausibleRange", params: { field: "price" } } },
    { name: "search", label: "Title", kind: "contains", step: { helper: "normalizeText", params: { field: "title" } } },
    { name: "window", label: "Date", kind: "timeWindow", step: { helper: "inTimeWindow", params: { dateField: "listed", window: "all" } } },
  ],
  dedup: { label: "Latest edition", defaultEnabled: true, step: { helper: "dedupByFields",
    params: { fields: ["key"], keep: "latest", order: "input", dateField: "listed" } } },
  statistics: [
    { kind: "summary", label: "Prices", measures },
    { kind: "groupedTable", label: "Categories", group: { helper: "groupByField", params: { field: "category" } },
      minimum: { helper: "minGroupSize", params: { size: 10 } }, measures,
      labelMap: { helper: "mapLabel", params: { field: "category", table: [{ from: "desk", to: "Desks" }] } } },
    { kind: "timeSeries", label: "Monthly median", group, measure: median },
    { kind: "histogram", label: "Distribution", bins: { helper: "histogram", params: { field: "price", bucketSize: 10 } },
      clip: { helper: "percentileClip", params: { field: "price", pLow: 0.1, pHigh: 0.9 } } },
    { kind: "trend", label: "Change", group, measure: median, direction: { helper: "trendDirection", params: {} } },
  ],
};

const fields: Field[] = [
  { name: "key", type: "integer" }, { name: "title", type: "text" }, { name: "listed", type: "text" },
  { name: "price", type: "number" }, { name: "category", type: "enum", values: ["desk", "lamp", "shelf"] },
  { name: "link", type: "url" }, { name: "image", type: "url" },
];
const network = { allowedOrigins: ["https://example.com"], pathPrefixes: ["/list"] };
const def: Definition = { schemaVersion: 1, kind: "newsletter", name: "Classifieds", fields, network,
  match: { subjectContains: "Catalog" }, identity: { fields: ["key"] },
  extract: { json: { items: "$[*]", columns: fields.map(f => ({ field: f.name, path: "$." + f.name })) } } };
const rows = Array.from({ length: 60 }, (_, i) => ({
  key: i, title: (i % 2 ? "Desk" : "Lamp") + " " + i, listed: `2024-0${1 + Math.floor(i / 12)}-12`,
  category: i < 32 ? "desk" : i < 54 ? "lamp" : "shelf", price: i + 5,
}));
const editions = [{ ...rows[0], price: 73, listed: "2024-03-18" }, { ...rows[3], price: 91, listed: "2024-01-04" }];
const records = [...rows, ...editions];
const deps = { now: Date.parse("2024-05-15"), timeZone: "America/Los_Angeles", network };
const compute = (state: ListingState = {}, input: readonly Row[] = records) => computeListingView(view, input, state, deps);

it("accepts a listing without changing preview ingestion or legacy statistics", () => {
  const legacy = { ...def, view: { fields: ["title"], statistics: [{ name: "total", pipeline: [metrics[0]] }] } };
  const withListing = validateDefinition({ ...legacy, view: { ...legacy.view, listing: view } });
  const input = { kind: "newsletter", sender: "catalog@example.com", subject: "Catalog", body: JSON.stringify(records) } as const;
  expect(runDefinitionPreview(withListing, input)).toEqual(runDefinitionPreview(legacy, input));
  expect(runDefinitionPreview(withListing, input).statistics).toEqual({ total: 60 });
});

it("matches an independent reference for every displayed statistic across the full filtered set", () => {
  const visible = [editions[0], ...rows.slice(1)];
  const summarize = (sample: typeof rows) => {
    const ns = sample.map(r => r.price).sort((a, b) => a - b);
    const mid = (ns[(ns.length - 1) >> 1] + ns[ns.length >> 1]) / 2;
    return [ns.length, mid, ns.reduce((a, b) => a + b, 0) / ns.length, ns[0], ns[ns.length - 1]];
  };
  const labels = ["count", "median", "mean", "min", "max"];
  const values = summarize(visible);
  const series = ["02", "03", "04", "05"].map(m => {
    const key = "2024-" + m;
    return { key, value: summarize(visible.filter(r => r.listed.startsWith(key)))[1] };
  });
  // Sorted sample is 6..64 followed by 73. Indices 6 and 54 give inclusive bounds 12..60.
  const buckets = [{ bucket: 10, count: 8 }, { bucket: 20, count: 10 }, { bucket: 30, count: 10 },
    { bucket: 40, count: 10 }, { bucket: 50, count: 10 }, { bucket: 60, count: 1 }];
  const result = compute({ page: 2, pageSize: 3 });
  expect(result.total).toBe(60);
  expect(result.cards.map(c => c.title)).toEqual(visible.slice(3, 6).map(r => r.title));
  expect(result.statistics).toEqual([
    { kind: "summary", label: "Prices", values: labels.map((label, i) => ({ label, value: values[i] })) },
    { kind: "groupedTable", label: "Categories", columns: labels, rows: ["desk", "lamp"].map(key => ({
      key, label: key === "desk" ? "Desks" : key, values: summarize(visible.filter(r => r.category === key)),
    })) },
    { kind: "timeSeries", label: "Monthly median", points: series },
    { kind: "histogram", label: "Distribution", buckets },
    { kind: "trend", label: "Change", value: "up" },
  ]);
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
});

it("combines all controls before dedup and computes options independently of filtering", () => {
  const filters = { category: "desk", price: { min: 29, max: 35 }, search: "  LAMP  ", window: "last3Months" };
  const model = compute({ filters });
  expect(model.cards.map(c => c.title)).toEqual(["Lamp 24", "Lamp 26", "Lamp 28", "Lamp 30"]);
  expect(model.appliedFilters).toEqual(filters);
  expect(model.filters[0].options).toEqual(["desk", "lamp", "shelf"]);
  expect(model.statistics[0]).toMatchObject({ values: [{ value: 4 }, { value: 32 }, { value: 32 }, { value: 29 }, { value: 35 }] });
  expect(compute({ filters: { price: { max: 5 } } }).cards[0].price).toBe("5");
  expect(compute({ dedup: false }).total).toBe(62);
  expect(compute({ filters: { window: "last3Months" } }).total).toBe(37);
  expect(compute({ filters: { price: { min: 8, max: 2 } } }).total).toBe(0);
  expect(compute({ filters: { search: ".*" } }).total).toBe(0);
});

it("uses the injected zone at a month boundary and handles an empty sample", () => {
  const data = [{ ...rows[0], listed: "2024-04-01T00:30:00Z" }, { ...rows[1], listed: "2024-04-01T08:00:00Z" }];
  expect(compute({}, data).statistics.find(b => b.kind === "timeSeries")).toMatchObject({ points: [{ key: "2024-04", value: 6 }] });
  expect(computeListingView(view, data, {}, { ...deps, timeZone: "UTC" }).statistics.some(b => b.kind === "timeSeries")).toBe(false);
  const empty = compute({}, []);
  expect(empty.cards).toEqual([]);
  expect(empty.statistics[0]).toMatchObject({ values: [{ value: 0 }, ...Array(4).fill({ value: null })] });
  expect(empty.statistics.map(b => b.kind)).toEqual(["summary", "trend"]);
  expect(empty.statistics[1]).toMatchObject({ value: null });
});

it("bounds input and pagination without silently changing aggregate totals", () => {
  const many = Array(5000).fill(rows[0]);
  const last = compute({ dedup: false, page: 999, pageSize: 900 }, many);
  expect(last).toMatchObject({ page: 25, pages: 25, pageSize: 200, total: 5000 });
  expect(last.cards).toHaveLength(200);
  expect(() => compute({}, [...many, rows[0]])).toThrow(RangeError);
  expect(() => compute({}, [{ title: "x".repeat(4097) }])).toThrow(RangeError);
  expect(() => compute({}, [{ price: Infinity }])).toThrow(RangeError);
});

it.each([
  [{ ...view, version: 2 }, "/version"],
  [{ ...view, icon: "remote" }, "/icon"],
  [{ ...view, template: "<b/>" }, "/template"],
  [{ ...view, card: { title: "missing" } }, "/card/title"],
  [{ ...view, card: { title: "title", image: "title" } }, "/card/image"],
  [{ ...view, card: { title: "title", html: "title" } }, "/card/html"],
  [{ ...view, filters: [{ ...view.filters[0], kind: "script" }] }, "/filters/0/kind"],
  [{ ...view, filters: [{ ...view.filters[0], regex: "unused" }] }, "/filters/0/regex"],
  [{ ...view, filters: [{ ...view.filters[0], step: { helper: "groupByField", params: { field: "price" } } }] }, "/filters/0/step/params/field"],
  [{ ...view, filters: [view.filters[1], view.filters[1]] }, "/filters/1/name"],
  [{ ...view, dedup: { ...view.dedup, step: metrics[0] } }, "/dedup/step/helper"],
  [{ ...view, dedup: { ...view.dedup, step: { helper: "resolveRedirects", params: { allowedHosts: ["example.com"], forbiddenPathPatterns: ["unsubscribe"] } } } }, "/dedup/step/helper"],
  [{ ...view, filters: [{ ...view.filters[0], step: { helper: "resolveRedirects", params: { allowedHosts: ["example.com"] } } }] }, "/filters/0/step/helper"],
  [{ ...view, statistics: [{ ...view.statistics[2], group: { ...group, params: { ...group.params, zone: "UTC" } } }] }, "/statistics/0/group/params/zone"],
  [{ ...view, statistics: [{ ...view.statistics[2], pipeline: [] }] }, "/statistics/0/pipeline"],
  [{ ...view, statistics: [{ ...view.statistics[1], labelMap: { helper: "mapLabel",
    params: { field: "title", table: [{ from: "a", to: "b" }] } } }] }, "/statistics/0/labelMap/params/field"],
  [{ ...view, statistics: Array(17).fill(view.statistics[0]) }, "/statistics"],
])("rejects an invalid listing at its JSON pointer (%#)", (listing, suffix) => {
  expect(() => validateDefinition({ ...def, view: { listing } })).toThrow(expect.objectContaining({ pointer: "/view/listing" + suffix }));
});

it("keeps missing fields separate on ordinary JSON objects with prototype-named columns", () => {
  const listing: ListingDefinition = { ...view, dedup: { ...view.dedup,
    step: { helper: "dedupByFields", params: { ...view.dedup.step.params, fields: ["toString"] } } } };
  expect(computeListingView(listing, rows.slice(0, 2), {}, deps).total).toBe(2);
});

it("selects a full-length Unicode enum label and formats a money card", () => {
  const category = "🪑".repeat(128);
  const sample = { ...rows[1], category, price: { amount: 15, currency: "USD" } };
  const model = computeListingView({ ...view, statistics: [] }, [sample, rows[0]], { filters: { category } }, deps);
  expect(model.total).toBe(1);
  expect(model.cards[0]).toMatchObject({ price: "15 USD", badges: [category] });
});

it("keeps transport URLs out of card text even when the caller omits the URL policy", () => {
  const tracking = "https://example.com/list?entry=sample";
  const card = { title: "title", subtitle: "link", badges: ["image", "category"] };
  for (const network of [deps.network, undefined]) {
    const model = computeListingView({ ...view, card }, [{ ...rows[0], title: tracking, link: tracking, image: tracking }], {}, { ...deps, network });
    expect(model.cards[0]).toMatchObject({ title: "", subtitle: "", badges: ["desk"] });
  }
});

it("rejects a hidden field in a listing card and requires a boolean display flag", () => {
  const definition = { ...def, view: { listing: view } };
  for (const name of ["title", "listed", "category", "image", "price", "link"]) {
    const fields = def.fields.map(f => f.name === name ? { ...f, display: false } : f);
    expect(() => validateDefinition({ ...definition, fields })).toThrow(/\/view\/listing\/card\//);
  }
  expect(() => validateDefinition({ ...def, fields: def.fields.map(f => ({ ...f, display: "false" })) })).toThrow(/\/display/);
});

it("omits a policy URL embedded in a card caption", () => {
  const model = compute({}, [{ ...rows[0], title: "View https://EXAMPLE.com:443/outside-prefix?entry=sample" }]);
  expect(model.cards[0].title).toBe("");
});

it("keeps the canonical link clickable while hiding transport URLs in card text", () => {
  const tracking = "https://example.com/list?entry=sample";
  const row = { ...rows[0], title: "View " + tracking, link: tracking };
  const canonical = "https://example.com/list/1";
  const card = (url: string) => computeListingView(view, [{ ...row, $canonicalUrl: url }], {}, deps).cards[0];
  expect(card(canonical)).toMatchObject({ title: "", link: canonical });
  for (const url of ["", "http://example.com/list/1", "https://example.org/list/1", "https://example.com/other"])
    expect(card(url).link).toBeNull();
});

it("only displays the money object's own bounded fields", () => {
  const price = Object.assign(Object.create({ qualifier: "unexpected" }), { amount: 12, currency: "CHF" });
  const sample = { ...rows[1], price };
  expect(computeListingView(view, [sample], {}, { ...deps, fields: [{ name: "price", type: "money", locale: "de-CH" }] }).cards[0].price).toBe("CHF 12");
});

it("suppresses a transport URL in a money qualifier", () => {
  const price = { amount: 12, currency: "CHF", qualifier: "https://example.com/list/1" };
  expect(compute({}, [{ ...rows[0], price }]).cards[0].price).toBe("");
});

it("groups typed card prices and normalizes only square metre quantity badges", () => {
  const listing = { ...view, card: { ...view.card, badges: ["area", "code"] } };
  const fields: Field[] = [
    { name: "price", type: "money", locale: "de-CH", currency: "CHF" },
    { name: "size", type: "number", derive: { helper: "parseQuantity", params: { field: "area", unit: "squareMetres", locale: "de-CH" } } },
  ];
  const card = (price: Row[string], area: string) => computeListingView(listing,
    [{ ...rows[0], price, area, code: "Model 42m2" }], {}, { ...deps, fields }).cards[0];
  expect(card({ amount: 2300000, currency: "CHF", qualifier: "asking" }, "156 m2"))
    .toMatchObject({ price: "CHF 2’300’000 asking", badges: ["156 m²", "Model 42m2"] });
  expect(card(12345.6789, "42.5m^2")).toMatchObject({ price: "12’345.6789", badges: ["42.5 m²", "Model 42m2"] });
  expect(card({ amount: null, currency: "CHF", qualifier: "On request" }, "Model m2").price).toBe("On request");
});

it("uses declared price locales and preserves unrelated numeric-looking labels", () => {
  const row = { ...rows[0], category: "42m2", price: { amount: 62500, currency: "EUR" } };
  const fields: Field[] = [{ name: "price", type: "money", currency: "EUR", locale: "de-DE" }];
  expect(computeListingView(view, [row], {}, { ...deps, fields }).cards[0])
    .toMatchObject({ price: "62.500 EUR", badges: ["42m2"] });
});

it("formats stored month subtitles with their declared month parser", () => {
  const month: Field = { name: "month", type: "month", derive: { helper: "monthYear",
    params: { field: "label", prefix: "REG", precision: "month" } } };
  const layout: ListingDefinition = { version: 1, label: "Catalog", card: { title: "title", subtitle: "label" } };
  const labels = ["REG 11/2038", "REG 9/2038", "11/2038", "4/2038", "REG 13/2038", "unrelated", undefined];
  const stored = labels.map(label => label === undefined ? {} : { label }) as Row[];
  const subtitles = (fields: Field[]) => computeListingView(layout, stored, {}, { ...deps, fields }).cards.map(c => c.subtitle);
  expect(subtitles([month])).toEqual(["11/2038", "09/2038", "11/2038", "04/2038", "REG 13/2038", "unrelated", ""]);
  expect(subtitles([])).toEqual(labels.map(label => label ?? ""));
});

it("validates fallback fields and permits only the declared text transformation", () => {
  const listing = (part: unknown) => ({ ...def, view: { listing: { ...view, dedup: { ...view.dedup, fallbackKey: [part] } } } });
  expect(() => validateDefinition(listing("missing"))).toThrow();
  expect(() => validateDefinition(listing({ helper: "normalizeText", params: { field: "price" } }))).toThrow();
  expect(() => validateDefinition(listing({ helper: "median", params: { field: "price", variant: "upper" } }))).toThrow();
});
