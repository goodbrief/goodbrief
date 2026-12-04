import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { parseListings } from "../adapters/examples/classifieds/parse.js";
import example from "./examples/classifieds.definition.json" with { type: "json" };
import { runDefinitionPreview } from "./preview.js";
import type { Definition, PreviewInput } from "./types.js";

const mail = (body: string): Extract<PreviewInput, { kind: "newsletter" }> => ({ kind: "newsletter", sender: "bulletin@example.com", subject: "Bulletin", body });
const silent = { items: [], rejected: [], identityKeys: [], warnings: [] };
const html: Definition = {
  schemaVersion: 1, name: "Catalog", kind: "newsletter", match: { senderDomain: "example.com" },
  fields: [{ name: "title", type: "text", required: true }, { name: "link", type: "url", required: true },
    { name: "count", type: "integer" }],
  identity: { fields: ["link"] },
  extract: { html: { items: 'main #catalog > section[data-state="open"]', columns: [
    { field: "title", selector: "div.labels b:nth-of-type(2)" },
    { field: "link", selector: "a", attribute: "href" },
    { field: "count", selector: ".count" },
  ] } },
  network: { allowedOrigins: ["https://example.com"], pathPrefixes: ["/list/"] },
};

it("matches the public parser on the same synthetic classifieds bulletin", () => {
  // Use the published plain-text bulletin as the reference fixture. Include both
  // publisher editions in one body so each unchanged parser sees its own links.
  const guide = readFileSync(new URL("../../../docs-site/src/content/docs/adapters/classifieds.md", import.meta.url), "utf8");
  const bulletin = guide.split("```text\n")[1].split("\n```")[0];
  const [desk, lamp] = bulletin.split("\n");
  const reference = new URL(desk.split(" | ")[1]).origin;
  const entries = [desk, lamp, desk.replace("Reading desk", "Updated desk"),
    desk.replace("desk-7", "a/b"), desk.replace("desk-7", " desk-7"),
    desk.replace("Reading desk", "Broken|title"), "Footer"];
  const referenceBody = entries.join("\r\n");
  const body = referenceBody + "\r\n" + referenceBody.replaceAll(reference, "https://example.com");
  const deps = { clock: { now: vi.fn() }, fetcher: { get: vi.fn() }, model: { complete: vi.fn() } };
  const result = runDefinitionPreview(example, mail(body), deps);
  expect(result.items).toEqual([{ key: "desk-7", title: "Updated desk" }, { key: "lamp-2", title: "Desk lamp" }]);
  expect(result.items).toEqual(parseListings(body));
  expect(result.identityKeys).toHaveLength(2);
  expect(new Set(result.identityKeys).size).toBe(2);
  expect(result.identityKeys[0]).toMatch(/^[0-9a-f]{64}$/);
  expect(runDefinitionPreview(example, mail(body)).identityKeys).toEqual(result.identityKeys);
  for (const fn of [deps.clock.now, deps.fetcher.get, deps.model.complete]) expect(fn).not.toHaveBeenCalled();

  // Also compare row-for-row on a single edition with only the prefix configured
  // for the reference publisher. Includes malformed lines and a duplicate update.
  const configured = structuredClone(example);
  configured.extract.lines.columns[1].prefix = reference + "/listings/";
  expect(runDefinitionPreview(configured, mail(referenceBody)).items).toEqual(parseListings(referenceBody));
});

it("uses literal mail predicates together and rejects sender lookalikes", () => {
  const def = { ...example, match: { senderAddress: "Bulletin@EXAMPLE.com", senderDomain: "EXAMPLE.com",
    subjectContains: "Bull", bodyContains: "Desk" } };
  const input = mail("Desk | https://example.com/listings/desk");
  expect(runDefinitionPreview(def, input).items).toHaveLength(1);
  for (const change of [{ sender: "bulletin@sub.example.com" }, { sender: "other@example.com" },
    { sender: "<bulletin@example.com>" }, { subject: "bull" }, { body: "desk" }]) {
    expect(runDefinitionPreview(def, { ...input, ...change })).toEqual(silent);
  }
});

it("extracts scoped typed fields from sanitized inert HTML and reports field failures", () => {
  const row = (link: string) => `<section data-state=open><div class=labels><b>ignore</b><i></i><b>Desk
    <script>throw Error()</script>&amp; chair</b></div><a href="${link}">link</a><i class=count>bad</i></section>`;
  const input = { ...mail(`<base href="https://example.org/"><main><div id=catalog>${row("desk")}${row("https://example.org/list/desk")}<section></section></div></main>`),
    baseUrl: "https://example.com/list/" };
  const result = runDefinitionPreview(html, input);
  expect(result.items).toEqual([{ title: "Desk\n    & chair", link: "https://example.com/list/desk" }]);
  expect(result.rejected).toEqual([{ index: 1, reason: "Missing or invalid fields: link" }]);
  expect(result.warnings).toContain("Item 0: invalid field count");
  expect(runDefinitionPreview(html, { ...input, baseUrl: "https://example.org/list/" }).items).toEqual([]);
});

const json: Definition = {
  schemaVersion: 1, name: "Catalog", kind: "crawler", match: { origin: "https://example.org:443", pathGlob: "/list/*/index" },
  extract: { json: { items: "$.catalog.groups[*].rows[*]", columns: [
    { field: "name", path: "$.item.name" }, { field: "price", path: "$.item.price" },
  ] } },
  fields: [{ name: "name", type: "text" }, { name: "price", type: "money", locale: "de-DE", currency: "EUR", required: true }],
  identity: { fields: ["name"] },
};
const crawl = (url: string, rows: unknown[]): PreviewInput => ({ kind: "crawler", url,
  body: JSON.stringify({ catalog: { groups: [{ rows: rows.map(item => ({ item })) }] } }) });

it("walks JSON paths, coerces localized and native numbers, normalizes identity and deduplicates", () => {
  const url = "https://example.org/list/sample/index";
  const first = { name: "Café table", price: "1.234,20" };
  const second = { name: "Cafe\u0301  table", price: 1200.3 };
  const result = runDefinitionPreview(json, crawl(url, [first, { price: 12 }, second, { name: "Lamp", price: "?" }]));
  expect(result.items).toEqual([{ name: second.name, price: { currency: "EUR", amount: 1200.3 } }]);
  expect(result.identityKeys).toEqual(runDefinitionPreview(json, crawl(url, [first])).identityKeys);
  expect(result.rejected).toEqual([{ index: 1, reason: "Missing or invalid fields: name" }, { index: 3, reason: "Missing or invalid fields: price" }]);
});

it("matches crawler origins and complete wildcard segments or bounded path prefixes", () => {
  for (const url of ["https://example.org/list//index", "http://example.org/list/a/index", "https://sub.example.org/list/a/index",
    "https://example.org/list/a/b/index", "https://example.org:444/list/a/index", "https://user@example.com/list/a/index"]) {
    expect(runDefinitionPreview(json, crawl(url, [{ name: "A", price: 1 }]))).toEqual(silent);
  }
  const prefix = { ...json, match: { origin: "https://example.org", pathPrefix: "/list" } };
  for (const path of ["/list", "/list/sample"]) expect(runDefinitionPreview(prefix,
    crawl("https://example.org" + path, [{ name: "A", price: 1 }])).items).toHaveLength(1);
  expect(runDefinitionPreview(prefix, crawl("https://example.org/list-more", [{ name: "A", price: 1 }]))).toEqual(silent);
  for (const glob of ["/*name", "/a/**", "/a/(b)", "/a/%2F"]) {
    expect(() => runDefinitionPreview({ ...json, match: { ...json.match, pathGlob: glob } }, mail(""))).toThrow("/match/pathGlob");
  }
});

it("fails closed on oversized input, DOM depth, node count, results and aggregate visits", () => {
  const def = { ...html, fields: [{ name: "name", type: "text", required: true }, { name: "note", type: "text" }],
    identity: { fields: ["name"] }, extract: { html: { items: "div", columns: [
      { field: "name", selector: "p" }, { field: "note", selector: ".note" },
    ] } } };
  const nested = "<div>".repeat(29) + "<i></i>".repeat(1900) + "</div>".repeat(29);
  for (const body of ["x".repeat(131073), "<b>".repeat(40), "a<!--b-->".repeat(2050), "<div></div>".repeat(501), nested]) {
    const result = runDefinitionPreview(def, mail(body));
    expect(result.items).toEqual([]);
    expect(result.warnings.length).toBe(1);
  }
  expect(runDefinitionPreview(def, mail("<div><p>" + "a".repeat(4097) + "</p></div>")).rejected).toHaveLength(1);
  expect(runDefinitionPreview(example, mail("é".repeat(8193))).warnings).toHaveLength(1);
});

it("rejects malformed, oversized or prototype-bearing JSON bodies without exposing input", () => {
  for (const body of ["<invalid>", '{"constructor":{}}', "[".repeat(40) + "]".repeat(40),
    JSON.stringify({ catalog: { groups: Array(501).fill({}) } })]) {
    const r = runDefinitionPreview(json, { kind: "crawler", url: "https://example.org/list/x/index", body });
    expect(r.items).toEqual([]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).not.toContain(body);
  }
});

it("previews editorial defaults without invoking the model or emitting items", () => {
  const complete = vi.fn();
  expect(runDefinitionPreview({ schemaVersion: 1, name: "Default", kind: "editorialDefaults",
    prompts: { instruction: "Plain text." } }, mail(""), { model: { complete } })).toEqual(silent);
  expect(complete).not.toHaveBeenCalled();
});

it("removes executable attributes, active tags and unsafe links before selecting values", () => {
  const def = { ...html, fields: ["text", "handler", "target", "script"].map(name => ({ name, type: "text" })),
    identity: { fields: ["text"] }, extract: { html: { items: "article", columns: [
      { field: "text" }, { field: "handler", attribute: "onclick" }, { field: "target", selector: "a", attribute: "href" },
      { field: "script", selector: "script" },
    ] } } };
  const result = runDefinitionPreview(def, mail('<article onclick="unused()"><script>unused()</script><a href="javascript:unused()">Desk</a></article>'));
  expect(result.items).toEqual([{ text: "Desk" }]);
  expect(result.rejected).toEqual([]);
});

it("enforces the required and optional field length limits after selecting text", () => {
  const def = { ...html, fields: [{ name: "key", type: "text" }, { name: "note", type: "text" }], identity: { fields: ["key"] },
    extract: { html: { items: "article", columns: [{ field: "key", attribute: "id" }, { field: "note" }] } } };
  const result = runDefinitionPreview(def, mail('<article id="desk">' + "x".repeat(4097) + "</article>"));
  expect(result.items).toEqual([{ key: "desk" }]);
  expect(result.warnings).toEqual(["Item 0: invalid field note"]);
});

it("requires relative URL values to resolve against an allowed base", () => {
  const def = { ...html, fields: [{ name: "url", type: "url" }], identity: { fields: ["url"] },
    extract: { json: { items: "$[*]", columns: [{ field: "url", path: "$" }] } } };
  const input = mail(JSON.stringify(["desk", "http://example.com/list/desk", "../outside",
    "https://example.com:444/list/desk", "https://example.org/list/desk", "https://example.com/list/lamp"]));
  const result = runDefinitionPreview(def, { ...input, baseUrl: "https://example.com/list/" });
  expect(result.items).toEqual([{ url: "https://example.com/list/desk" }, { url: "https://example.com/list/lamp" }]);
  expect(result.rejected).toHaveLength(4);
  expect(runDefinitionPreview(def, input).items).toEqual([{ url: "https://example.com/list/lamp" }]);
});

it("rejects excessive HTML nesting before moving or sanitizing the parsed tree", () => {
  const result = runDefinitionPreview(html, mail("<div>".repeat(4000)));
  expect(result).toEqual({ ...silent, warnings: ["Extraction limit exceeded"] });
});

it("returns no items for an HTML document without a body element", () => {
  expect(runDefinitionPreview(html, mail("<frameset></frameset>"))).toEqual(silent);
});
