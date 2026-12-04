import { expect, it, vi } from "vitest";
import example from "./examples/classifieds.definition.json" with { type: "json" };
import { DefinitionError } from "./limits.js";
import { normalizeNetwork, safeFetchOptions } from "./network.js";
import { validateDefinition } from "./validate.js";

function fails(input: unknown, pointer: string) {
  let error: unknown;
  try { validateDefinition(input); } catch (e) { error = e; }
  expect(error).toBeInstanceOf(DefinitionError);
  expect((error as DefinitionError).pointer).toBe(pointer);
  expect((error as Error).message.length).toBeLessThan(256);
}

it("validates the public example and closed editorial defaults", () => {
  expect(validateDefinition(example)).toEqual(example);
  const defaults = { schemaVersion: 1, kind: "editorialDefaults", name: "Notes", prompts: { instruction: "Use plain text." } };
  expect(validateDefinition(defaults)).toEqual(defaults);
  fails({ ...defaults, fields: example.fields }, "/fields");
  fails({ ...defaults, prompts: { ...defaults.prompts, template: "unused" } }, "/prompts/template");
});

it("reports bounded JSON pointers for invalid shapes, limits and references", () => {
  fails({ ...example, schemaVersion: 2 }, "/schemaVersion");
  fails({ ...example, "a/b~c": 1 }, "/a~1b~0c");
  fails({ ...example, name: "x".repeat(10000) }, "/name");
  fails({ ...example, fields: Array(65).fill(example.fields[0]) }, "/fields");
  fails({ ...example, fields: [example.fields[0], example.fields[0]] }, "/fields/1/name");
  fails({ ...example, diff: { fields: ["missing"] } }, "/diff/fields/0");
  fails({ ...example, publish: { titleField: "missing" } }, "/publish/titleField");
  fails({ ...example, identity: { fields: ["key", "key"] } }, "/identity/fields/1");
  fails({ ...example, identity: { fields: ["key"], sql: "unused" } }, "/identity/sql");
  fails({ ...example, fields: [{ name: "constructor", type: "text" }] }, "/fields/0/name");
  const deep = JSON.parse('{"a":'.repeat(20) + '0' + '}'.repeat(20));
  fails({ ...example, extra: deep }, "/extra" + "/a".repeat(12));
});

it("validates bounded literal empty rules and publication choices on data definitions", () => {
  for (const mode of ["items", "issue"]) {
    for (const emptyResult of [{ when: "noItems" }, { when: "marker", marker: "No issues (today)." }]) {
      const def = { ...example, publish: { mode }, emptyResult };
      expect(validateDefinition(def)).toEqual(def);
    }
  }
  fails({ ...example, publish: { mode: "other" } }, "/publish/mode");
  fails({ ...example, publish: {} }, "/publish");
  fails({ ...example, emptyResult: { when: "marker" } }, "/emptyResult/marker");
  fails({ ...example, emptyResult: { when: "marker", marker: "  " } }, "/emptyResult/marker");
  fails({ ...example, emptyResult: { when: "marker", marker: "x".repeat(257) } }, "/emptyResult/marker");
  fails({ ...example, emptyResult: { when: "noItems", marker: "absent" } }, "/emptyResult/marker");
  fails({ ...example, emptyResult: { when: "noItems", code: "invalid" } }, "/emptyResult/code");
});

it("rejects non-JSON values, accessors, sparse arrays, cycles and prototype keys", () => {
  const getter = vi.fn();
  for (const value of [NaN, Infinity, new Date(), Symbol(), 1n, new Map(), undefined, getter,
    Object.defineProperty({}, "bad", { get: getter }), new Proxy({}, { ownKeys: getter })]) {
    expect(() => validateDefinition(value)).toThrow(DefinitionError);
  }
  const cycle = { loop: {} };
  cycle.loop = cycle;
  fails(cycle, "/loop");
  fails({ ...example, fields: Array(2) }, "/fields");
  for (const key of ["__proto__", "constructor", "prototype"]) {
    fails({ ...example, library: JSON.parse(`{"${key}":true}`) }, "/library/" + key);
  }
  expect(getter).not.toHaveBeenCalled();
});

it.each([":has(a)", "li:not(a)", "p::before", "[href^=x]", "[href*=x]", "[href~=x]", "[href$=x]",
  "[href]", ":nth-of-type(2n)", "p + p", "a, b", "*", "a\\31", "x()", "x".repeat(257)])(
  "rejects unsupported selector %s", selector => {
    const html = { items: "li", columns: [{ field: "title", selector }, { field: "key" }] };
    fails({ ...example, extract: { html } }, "/extract/html/columns/0/selector");
  });

it.each(["/desk/i", "d.*sk", "(desk|chair)", "[a-z]", "\\d+", "^desk$"])("rejects regex-looking mail match %s", subjectContains => {
  fails({ ...example, match: { subjectContains } }, "/match/subjectContains");
});

it.each(["..", "$..key", "$[0]", "$.a[?(@.key)]", "$.constructor", "$['a']"])("rejects unsupported JSON path %s", items => {
  const json = { items, columns: [{ field: "title", path: "$" }, { field: "key", path: "$" }] };
  fails({ ...example, extract: { json } }, "/extract/json/items");
});

const network = { allowedOrigins: ["https://EXAMPLE.com:443"], pathPrefixes: ["/list"] };
it.each(["http://example.org", "https://localhost", "https://a.localhost", "https://127.0.0.1",
  "https://[::1]", "https://2130706433", "https://192.0.2.1", "https://example.com:80",
  "https://a@example.com", "https://@example.com", "https://*.example.org", "https://example.com/foo",
  "https://example.com?x", "https://example.com#x"])("rejects origin %s", origin => {
  fails({ ...example, network: { ...network, allowedOrigins: [origin] } }, "/network/allowedOrigins/0");
});

it.each(["headers", "authorization", "cookie", "credentials", "method"])("rejects network option %s", key => {
  fails({ ...example, network: { ...network, [key]: "unused" } }, "/network/" + key);
  expect(() => safeFetchOptions({ ...network, [key]: "unused" }, "https://example.com/list")).toThrow(DefinitionError);
});

it("normalizes the allowlist, clamps every hard cap and respects lower limits", () => {
  const large = { maxBytes: 9_000_000, maxRedirects: 200, timeoutMs: 200_000, maxRequestsPerRun: 200 };
  expect(normalizeNetwork({ ...network, ...large })).toEqual({
    allowedOrigins: ["https://example.com"], pathPrefixes: ["/list"],
    maxBytes: 1_048_576, maxRedirects: 3, timeoutMs: 10_000, maxRequestsPerRun: 16,
  });
  const small = { maxBytes: 1024, maxRedirects: 1, timeoutMs: 240, maxRequestsPerRun: 2 };
  const policy = normalizeNetwork({ ...network, ...small });
  expect(policy).toMatchObject(small);
  expect(safeFetchOptions(policy, "https://example.com/list/one")).toEqual({
    method: "GET", credentials: "omit", redirect: "manual", maxRedirects: 0, maxBytes: 1024, timeoutMs: 240,
  });
  expect(normalizeNetwork({ ...network, maxRedirects: 0 }).maxRedirects).toBe(0);
  for (const [key, value] of Object.entries({ maxBytes: 0, maxRedirects: -1, timeoutMs: 0.1, maxRequestsPerRun: 0 })) {
    fails({ ...example, network: { ...network, [key]: value } }, "/network/" + key);
  }
});

it.each(["https://example.org/list", "https://example.com/listing", "https://example.com/list/%2foutside",
  "https://example.com/list/%252e%252e", "https://example.com/list/../outside", "https://example.com:444/list",
  "https://a@example.com/list", "https://@example.com/list", "http://example.com/list"])("denies hop %s", url => {
  expect(() => safeFetchOptions(network, url)).toThrow("/network");
});

it("rejects mixed matchers, unsafe field paths and unknown extraction columns", () => {
  fails({ ...example, match: { senderDomain: "example.com", origin: "https://example.org" } }, "/match/origin");
  fails({ ...example, kind: "crawler", match: { origin: "https://example.org", pathPrefix: "/", pathGlob: "/*" } }, "/match");
  fails({ ...example, extract: { json: { items: "$", columns: [
    { field: "key", path: "$" }, { field: "title", path: "$.constructor" },
  ] } } }, "/extract/json/columns/1/path");
  fails({ ...example, extract: { html: { items: "p", columns: [{ field: "other" }] } } }, "/extract/html/columns/0/field");
  fails({ ...example, network: { ...network, pathPrefixes: ["/list/../outside"] } }, "/network/pathPrefixes/0");
});

it("closes every object in the versioned schema", async () => {
  const { default: schema } = await import("./definitionSchema.js");
  function check(node: unknown) {
    if (!node || typeof node !== "object") return;
    if ("type" in node && node.type === "object") expect(node).toHaveProperty("additionalProperties", false);
    Object.values(node).forEach(check);
  }
  check(schema);
});
