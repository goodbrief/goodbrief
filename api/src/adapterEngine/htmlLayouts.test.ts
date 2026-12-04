import { expect, it } from "vitest";
import { runDefinitionPreview, validateDefinition } from "./index.js";
import type { Definition, Layout } from "./types.js";

const layout: Layout = {
  name: "cards", start: "b.start", ancestorLevels: 1, includeFollowingUntil: "hr", maxFollowing: 2,
  requiredAnchor: { tag: "a", attribute: { name: "title", value: "Details" }, textEquals: "See details" },
  columns: [
    { field: "name", selector: "b.start" }, { field: "url", scope: "anchor", attribute: "href" },
    { field: "tags", all: { selector: "i", limit: 2 } },
    { field: "images", all: { selector: "img", attribute: "src", limit: 3 } },
    { field: "header", scope: "document", selector: "header" },
  ],
};
const base: Definition = { schemaVersion: 1, name: "Sample", kind: "newsletter", match: { senderDomain: "alerts.example.com" },
  network: { allowedOrigins: ["https://example.org"], pathPrefixes: ["/card"] },
  fields: [{ name: "name", type: "text", format: "literal" }, { name: "url", type: "url", required: true },
    { name: "tags", type: "textList" }, { name: "images", type: "urlList" }, { name: "header", type: "text" },
    { name: "received", type: "text", fromInput: "receivedAt" }, { name: "subject", type: "text", fromInput: "subject" }],
  identity: { fields: ["name"] }, extract: { html: { layouts: [layout] }, expectedCount: {
    source: "subject", grammar: "leadingInteger", whenPresent: true, compare: "recognizedCards", onMismatch: "warn" } } };
const mail = { kind: "newsletter", subject: "1 card", sender: "fixture@alerts.example.com" } as const;
const card = '<section><b class="start"> A… </b><i>x</i><i>y</i><i>z</i></section>';
const link = '<aside><a href="https://example.org/card/one">See details</a></aside>';
const alternate = (body: string) => runDefinitionPreview(base, { ...mail, body });

it("bounds ancestor and sibling traversal and projects the anchor selected by exact attribute or text", () => {
  const attr = link.replace("See details", "Continue").replace("<a ", '<a title="Details" ');
  const run = alternate("<header>Header</header>" + card + "<aside></aside>" + attr);
  expect(run).toMatchObject({ outcome: "matched", items: [{ name: " A… ", url: "https://example.org/card/one",
    header: "Header", tags: ["x", "y"], images: [], subject: "1 card" }], rejected: [], warnings: [] });
  expect(alternate(card + link).items).toHaveLength(1);
  for (const body of [card + "<hr>" + link, card + "<aside><hr></aside>" + link, card + "<p></p><p></p>" + attr,
    card + link.replace("See details", "See details now"), card + link.replace("<a ", '<a title="details" ')]) {
    expect(alternate(body)).toMatchObject({ outcome: "unrecognizedTemplate", items: [], warnings: ["Expected 1 cards, recognized 0"] });
  }
  expect(alternate(card + card.replace(" A… ", "B") + link).items.map(i => i.name)).toEqual(["B"]);
  expect(alternate(card + "<section>" + card.replace(" A… ", "B") + link + "</section>").items.map(i => i.name)).toEqual(["B"]);
});

it("bounds multi-value URLs and applies the network policy to every projected URL", () => {
  const img = '<img src="https://example.org/card/image">';
  const run = alternate(card.replace("</section>", img.repeat(4) + "</section>") + link);
  expect(run.items[0].images).toEqual(Array(3).fill("https://example.org/card/image"));
  const bad = alternate(card.replace("</section>", img + img.replace("/card/", "/outside/") + "</section>") + link);
  expect(bad.items[0].images).toBeUndefined();
  expect(bad.warnings).toEqual(["Item 0: invalid field images"]);
  // The anchor structurally recognizes one card even if its URL fails field validation.
  expect(alternate(card + link.replace("/card/", "/outside/"))).toMatchObject({ items: [],
    rejected: [{ index: 0, reason: "Missing or invalid fields: url" }], warnings: [] });
});

it("uses declaration order for competing layouts and DOM order for cards", () => {
  const second: Layout = { ...layout, name: "other", start: ".other", columns: layout.columns.map(c =>
    c.field === "name" ? { field: "name", selector: ".other" } : c) };
  const def = { ...base, extract: { html: { layouts: [layout, second, { ...layout, name: "last" }] } } };
  const body = card.replace("start", "other").replace(" A… ", "B") + link + card + link;
  expect(runDefinitionPreview(def, { ...mail, body }).items.map(i => i.name)).toEqual(["B", " A… "]);
});

it("limits all layouts together and fails closed when the shared selector budget is exhausted", () => {
  const def = { ...base, fields: [{ name: "name", type: "text" }], extract: { html: { layouts: [
    { name: "one", items: "b", columns: [{ field: "name" }] }, { name: "two", items: "i", columns: [{ field: "name" }] },
  ] } } };
  expect(runDefinitionPreview(def, { ...mail, body: "<b>A</b><i>B</i>".repeat(251) })).toMatchObject({
    items: [], warnings: ["Extraction limit exceeded"],
  });
  const expensive = { ...def, fields: [{ name: "name", type: "text" }, { name: "missing", type: "text" }],
    extract: { html: { layouts: [{ name: "items", items: "b", columns: [{ field: "name" },
      { field: "missing", scope: "document", selector: ".absent" }] }] } } };
  expect(runDefinitionPreview(expensive, { ...mail, body: "<b>A</b>".repeat(400) })).toMatchObject({
    items: [], warnings: ["Extraction limit exceeded"],
  });
});

it("checks the envelope before diagnostics and reports malformed dates without exposing input", () => {
  expect(runDefinitionPreview(base, mail)).toMatchObject({ outcome: "missingHtml" });
  expect(runDefinitionPreview(base, { ...mail, sender: "fixture@else.example.com" }).outcome).toBeUndefined();
  expect(runDefinitionPreview(base, { ...mail, body: card + link, receivedAt: "2040-02-30" }).warnings)
    .toEqual(["Item 0: invalid field received"]);
  expect(runDefinitionPreview(base, { ...mail, body: card + link, receivedAt: "2040-02-29T23:40:00+02:00" }).items[0].received)
    .toBe("2040-02-29T23:40:00+02:00");
  expect(runDefinitionPreview(base, { ...mail, subject: "1.5 cards", body: card + link }).warnings)
    .toEqual(["Invalid expected card count"]);
});

it("rejects unbounded, ambiguous and executable extraction settings even for empty previews", () => {
  const withLayout = (changes: object) => ({ ...base, extract: { html: { layouts: [{ ...layout, ...changes }] } } });
  for (const def of [
    withLayout({ ancestorLevels: 9 }), withLayout({ maxFollowing: 0 }), withLayout({ start: ":has(a)" }),
    withLayout({ columns: [{ field: "images", all: { selector: "img", limit: 9 } }] }),
    withLayout({ requiredAnchor: { tag: "a", expression: "unused" } }),
    withLayout({ requiredAnchor: { tag: "a" } }), withLayout({ includeFollowingUntil: "a + b" }),
    withLayout({ columns: [{ field: "name", all: { selector: "i", limit: 1 } }] }),
    { ...base, extract: { html: { layouts: Array(9).fill(layout) } } },
    { ...base, extract: { html: { layouts: [layout, layout] } } },
    { ...base, extract: { html: { layouts: [layout], items: "p" } } },
    { ...base, extract: { html: { items: "p", columns: layout.columns } } },
    { ...base, extract: { ...base.extract, expectedCount: { ...base.extract.expectedCount, grammar: "(.*)" } } },
    { ...base, fields: [...base.fields, { name: "bad", type: "text", fromInput: "headers" }] },
  ]) expect(() => validateDefinition(def)).toThrow();
});
