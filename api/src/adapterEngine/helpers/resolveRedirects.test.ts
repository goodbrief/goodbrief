import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resolveLinks, runDefinitionPreview, validateDefinition, type ResolverDeps, type ResolveRedirectsParams } from "../index.js";
import { memoryLimiter } from "../testing/resolverLimiter.js";
import { runRecorded, type HttpReply, type Recording } from "../testing/replay.js";
import { registry } from "./registry.js";

const { lookup, transport } = vi.hoisted(() => ({ lookup: vi.fn(), transport: vi.fn<typeof fetch>() }));
vi.mock("dns", () => ({ promises: { lookup } }));
// Exercise the real safeFetch down to DNS, request options and the bounded response stream.
vi.mock("undici", () => ({ fetch: transport, Agent: class { async destroy() {} } }));
beforeEach(() => {
  lookup.mockReset().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  transport.mockReset();
});
afterEach(() => vi.useRealTimers());

const origin = "https://example.com";
const listings = "https://list.example.com";
const start = origin + "/jump/start";
const middle = origin + "/jump/next";
const final = listings + "/item/AB-123";
const network = { allowedOrigins: [origin, listings], pathPrefixes: ["/jump", "/item"] };
const params: ResolveRedirectsParams = {
  allowedHosts: ["example.com", "list.example.com"], forbiddenPathPatterns: ["unsubscribe", "/item/*/delete", "login"],
  canonical: { origin: listings, path: "/item/{id}" },
};

const scope = { ownerId: "owner-a", definitionId: "definition-a" };
type Method = "HEAD" | "GET";
const reply = (url: string, status: number, headers: Record<string, string> = {}, body = "", method: Method = "HEAD") =>
  ({ url, method, reply: { status, headers, body } });
const redirect = (url: string, location: string) => reply(url, 302, { location, "set-cookie": "sample=value" });
const chain = [redirect(start, "next"), redirect(middle, final), reply(final, 200)];

async function replay(http: Recording["http"], links = [start], options: {
  params?: Partial<typeof params>; policy?: ResolveRedirectsParams; deps?: Partial<ResolverDeps>;
  response?: (record: HttpReply) => Response;
} = {}) {
  const deps = { ...scope, network, limiter: memoryLimiter(), ...options.deps };
  const { result, transcript } = await runRecorded({ http }, async inputs => {
    transport.mockImplementation(async (url, init) => {
      const record = await inputs.http(init.method as Method, String(url));
      return options.response?.(record) ?? new Response(init.method === "GET" ? record.body : null,
        { status: record.status, headers: record.headers });
    });
    return resolveLinks(links, options.policy ?? { ...params, ...options.params }, deps);
  });
  // Check after resolution so an assertion can never be caught as a remote error.
  for (const [, init] of transport.mock.calls) {
    expect(init).toMatchObject({ redirect: "manual", credentials: "omit" });
    expect([...new Headers(init.headers).keys()]).toEqual([]);
    expect(init.body).toBeUndefined();
  }
  return { result, urls: transcript.flatMap(event => event.kind === "http" ? [event.url] : []) };
}

it("follows exact hosts and relative Location, strips fragments and derives a closed canonical URL", async () => {
  const target = final + "?source=one";
  const r = await replay([chain[0], redirect(middle, target + "#part"), reply(target, 200)]);
  expect(r.urls).toEqual([start, middle, target]);
  expect(r.result).toEqual([{ status: "verified", reason: "ok", finalUrl: target, canonicalUrl: final, id: "AB-123", hops: 2 }]);
});

it.each([
  ["https://other.example.com/item/AB-123", "outside-policy"], [listings + "/items/AB-123", "outside-policy"],
  [listings + "/item/Unsubscribe-now", "forbidden-path"], [listings + "/item/one/DELETE", "forbidden-path"],
  ["https://127.0.0.1/item/AB-123", "outside-policy"], ["https://[::1]/item/AB-123", "outside-policy"],
  ["http://example.com/jump/next", "outside-policy"], ["https://user@example.com/jump/next", "outside-policy"],
  ["https://@example.com/jump/next", "outside-policy"], ["https://example.com:8443/jump/next", "outside-policy"],
  ["/jump/start#again", "loop"],
])("refuses an unsafe Location before another DNS lookup or request (%#)", async (location, reason) => {
  const r = await replay([redirect(start, location)], [start], { params: { maxHops: 0, acceptFinalLocationAtLimit: true } });
  expect(r).toEqual({ urls: [start], result: [{ status: "refused", reason, hops: 1 }] });
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("refuses a host removed by the resolver allowlist mid-chain with redirect budget left", async () => {
  const r = await replay(chain.slice(0, 2), [start], {
    params: { allowedHosts: ["example.com"], canonical: { origin, path: "/item/{id}" } },
  });
  expect(r).toEqual({ urls: [start, middle], result: [{ status: "refused", reason: "outside-policy", hops: 2 }] });
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("checks the initial link and the resolver's narrower allowlist before contact", async () => {
  const r = await replay([], [origin + "/jump/login", final], {
    params: { allowedHosts: ["example.com"], canonical: { origin, path: "/item/{id}" } },
  });
  expect(r.result.map(item => item.reason)).toEqual(["forbidden-path", "outside-policy"]);
  expect(lookup).not.toHaveBeenCalled();
});

it.each([false, true])("checks the last Location with acceptance set to %s", async acceptFinalLocationAtLimit => {
  const r = await replay(chain.slice(0, 2), [start], { params: { maxHops: 1, acceptFinalLocationAtLimit } });
  expect(r.urls).toEqual([start, middle]);
  expect(r.result).toEqual([acceptFinalLocationAtLimit ?
    { status: "verified", reason: "canonical-location", finalUrl: final, canonicalUrl: final, id: "AB-123", hops: 2 } :
    { status: "refused", reason: "hop-limit", hops: 2 }]);
  expect(lookup).toHaveBeenCalledTimes(acceptFinalLocationAtLimit ? 3 : 2);
});

it.each([false, true])("refuses private DNS for fetched and unfetched targets (%s)", async acceptFinalLocationAtLimit => {
  lookup.mockImplementation(async (host: string) => [{ family: 4, address: host === "example.com" ? "93.184.216.34" : "127.0.0.1" }]);
  const r = await replay([redirect(start, final)], [start], { params: { maxHops: acceptFinalLocationAtLimit ? 0 : 1, acceptFinalLocationAtLimit } });
  expect(r).toEqual({ urls: [start], result: [{ status: "refused", reason: "unsafe-address", hops: 1 }] });
});

it.each([listings + "/item/bad_id", listings + "/item/" + "a".repeat(65), origin + "/item/AB-123",
  listings + "/item/one/two"])("requires a canonical match even for an allowed Location (%#)", async target => {
  const options = { params: { maxHops: 0, acceptFinalLocationAtLimit: true } };
  expect((await replay([redirect(start, target)], [start], options)).result[0].reason).toBe("hop-limit");
  expect((await replay([reply(target, 200)], [target])).result[0]).toEqual({ status: "unverified", reason: "canonical-mismatch", hops: 0 });
});

it("caches successes and failures by exact input and shares a request budget across the batch", async () => {
  const r = await replay([reply(final, 200), redirect(start, final)], [final, start, final, start, middle],
    { deps: { network: { ...network, maxRequestsPerRun: 2 } } });
  expect(r.urls).toEqual([final, start]);
  expect(r.result.map(item => item.reason)).toEqual(["ok", "request-limit", "ok", "request-limit", "request-limit"]);
  expect(r.result[1]).toEqual(r.result[3]);
});

it("charges every contacted destination, including a DNS-only acceptance, against scoped quotas", async () => {
  const limiter = memoryLimiter({ owner: 10, definition: 10, destination: 1 });
  const consume = vi.spyOn(limiter, "consume");
  const r = await replay([reply(final, 200), redirect(start, final)], [final, start],
    { params: { maxHops: 0, acceptFinalLocationAtLimit: true }, deps: { limiter } });
  expect(r.result.map(item => item.reason)).toEqual(["ok", "rate-limit"]);
  expect(consume.mock.calls).toEqual([listings, origin, listings].map(url => [scope.ownerId, scope.definitionId, url]));
  expect(lookup).toHaveBeenCalledTimes(2);
});

it("honors shared owner and definition quotas across runs and resumes in a new window", async () => {
  let now = 0;
  const limiter = memoryLimiter({ owner: 2, definition: 1, destination: 4 }, () => now);
  const resolve = async (ownerId: string, definitionId: string) => (await replay([reply(final, 200)], [final],
    { deps: { ownerId, definitionId, limiter } })).result[0].reason;
  expect(await resolve("owner-a", "definition-a")).toBe("ok");
  expect(await resolve("owner-a", "definition-a")).toBe("rate-limit");
  expect(await resolve("owner-a", "definition-b")).toBe("ok");
  expect(await resolve("owner-a", "definition-c")).toBe("rate-limit");
  expect(await resolve("owner-b", "definition-a")).toBe("ok");
  now = 60_000;
  expect(await resolve("owner-a", "definition-a")).toBe("ok");
});

it("fails closed on limiter errors and redacts remote diagnostics", async () => {
  const failed = () => Promise.reject(new Error("untrusted diagnostics"));
  const r = await replay([], [start], { deps: { limiter: { consume: failed } } });
  expect(r.result).toEqual([{ status: "unverified", reason: "limiter-error", hops: 0 }]);
  expect(lookup).not.toHaveBeenCalled();
  lookup.mockImplementationOnce(failed);
  expect((await replay([], [start])).result).toEqual([{ status: "unverified", reason: "dns", hops: 0 }]);
});

it.each([[404, "http-status"], [500, "http-status"], [300, "http-status"], [301, "missing-location"]])(
  "reports HTTP %i without returning an unverified URL", async (status: number, reason: string) => {
    expect((await replay([reply(start, status)])).result).toEqual([{ status: "unverified", reason, hops: 0 }]);
  });

it("keeps GET opt-in across a cross-origin chain without forwarding response headers", async () => {
  const http = [reply(start, 303, { location: final, "set-cookie": "sample=value" }, "", "GET"),
    reply(final, 200, {}, "sample", "GET")];
  const r = await replay(http, [start], { params: { method: "GET" } });
  expect(r.urls).toEqual([start, final]);
  expect(r.result[0]).toMatchObject({ status: "verified", reason: "ok", hops: 1 });
});

it("keeps remote connection failures unverified with a bounded diagnostic", async () => {
  const r = await replay([reply(start, 200)], [start], { response: () => { throw new Error("remote details"); } });
  expect(r.result).toEqual([{ status: "unverified", reason: "network-error", hops: 0 }]);
});

it("requires explicit GET and bounds both declared and streamed response size", async () => {
  const get = (body: string, headers = {}) => [reply(final, 200, headers, body, "GET")];
  const options = { params: { method: "GET" as const } };
  expect((await replay(get("small"), [final], options)).result[0].status).toBe("verified");
  expect((await replay(get("x".repeat(8193)), [final], options)).result[0]).toMatchObject({ status: "refused", reason: "size" });
  expect((await replay(get("", { "content-length": "6" }), [final], { ...options,
    deps: { network: { ...network, maxBytes: 5 } } })).result[0]).toMatchObject({ status: "refused", reason: "size" });
});

it("times out a stalled GET body and a DNS-only Location check", async () => {
  vi.useFakeTimers();
  const deps = { network: { ...network, timeoutMs: 50 } };
  const body = replay([reply(final, 200, {}, "", "GET")], [final], { deps, params: { method: "GET" },
    response: () => new Response(new ReadableStream()) });
  await vi.advanceTimersByTimeAsync(51);
  expect((await body).result[0]).toMatchObject({ status: "unverified", reason: "timeout" });
  lookup.mockResolvedValueOnce([{ family: 4, address: "93.184.216.34" }]).mockImplementationOnce(() => new Promise(() => {}));
  const location = replay([redirect(start, final)], [start], { deps, params: { maxHops: 0, acceptFinalLocationAtLimit: true } });
  await vi.advanceTimersByTimeAsync(51);
  expect((await location).result[0]).toMatchObject({ status: "unverified", reason: "timeout" });
});

const definition = { schemaVersion: 1, name: "Listings", kind: "crawler", match: { origin, pathPrefix: "/jump" },
  fields: [{ name: "id", type: "text" }], identity: { fields: ["id"] },
  extract: { lines: { delimiter: "|", columns: [{ field: "id", index: 0 }] } }, network };
const helper = { helper: "resolveRedirects", params };

it("registers version one and keeps preview offline with or without the opt-in", async () => {
  const input = { kind: "crawler" as const, url: start, body: "one" };
  const ordinary = runDefinitionPreview(definition, input);
  expect(ordinary.items).toEqual([{ id: "one" }]);
  expect(runDefinitionPreview({ ...definition, resolveLinks: helper }, input)).toEqual(ordinary);
  expect(lookup).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
  expect(registry.resolveRedirects.version).toBe(1);
  const { run } = registry.resolveRedirects.compile(params, "/params", network);
  await expect(run([], { ...scope, limiter: memoryLimiter() })).resolves.toEqual([]);
  await expect(run(Array(501).fill(start), { ...scope, limiter: memoryLimiter() })).rejects.toThrow("/links");
});

it.each([
  { allowedHosts: ["*.example.com"] }, { allowedHosts: ["other.example.com"] }, { allowedHosts: ["example.com:443"] },
  { maxHops: 4 }, { maxHops: -1 }, { method: "POST" }, { headers: {} }, { acceptFinalLocationAtLimit: 1 },
  { forbiddenPathPatterns: ["**"] }, { forbiddenPathPatterns: ["/action/*delete"] }, { forbiddenPathPatterns: Array(33).fill("path") },
  { canonical: { origin: listings, path: "/item/{id}/{id}" } }, { canonical: { origin: listings, path: "/item/{id}.html" } },
  { canonical: { origin: listings, path: "/item/{id}", expression: "id" } }, { canonical: { origin: "https://other.example.com", path: "/item/{id}" } },
])("rejects invalid resolver data before execution (%#)", patch => {
  expect(() => validateDefinition({ ...definition, resolveLinks: { ...helper, params: { ...params, ...patch } } })).toThrow("/resolveLinks/params");
});

it("requires network policy, enforces its lower redirect cap and reserves the helper for network use", () => {
  const { network: _policy, ...offline } = definition;
  expect(() => validateDefinition({ ...offline, resolveLinks: helper })).toThrow("/network");
  expect(() => validateDefinition({ ...definition, network: { ...network, maxRedirects: 1 },
    resolveLinks: { ...helper, params: { ...params, maxHops: 2 } } })).toThrow("/maxHops");
  expect(() => validateDefinition({ ...definition, view: { statistics: [{ name: "sample", pipeline: [helper] }] } })).toThrow("/helper");
});

it("allows a fetched 2xx without a template and requires a template for DNS-only acceptance", async () => {
  const plain = { allowedHosts: params.allowedHosts, forbiddenPathPatterns: [] };
  const deps = { ...scope, network, limiter: memoryLimiter() };
  const { result } = await runRecorded({ http: [reply(start, 204)] }, async inputs => {
    transport.mockImplementation(async (url, init) => new Response(null,
      { status: (await inputs.http(init.method as Method, String(url))).status }));
    return resolveLinks([start], plain, deps);
  });
  expect(result).toEqual([{ status: "verified", reason: "ok", hops: 0, finalUrl: start }]);
  expect(() => validateDefinition({ ...definition,
    resolveLinks: { ...helper, params: { ...plain, acceptFinalLocationAtLimit: true } } })).toThrow("/canonical");
});

const keyPolicy = {
  source: { origin: "https://click.news.example.com", path: "/open" },
  maxRedirects: 1, target: { origin: "https://listings.example.org", path: "/listing" },
  key: { queryParam: "item", format: "digits", cardinality: "one" }, canonicalQuery: ["item"],
} satisfies ResolveRedirectsParams;
const click = keyPolicy.source.origin + keyPolicy.source.path;
const listing = keyPolicy.target.origin + keyPolicy.target.path;
const keyNetwork = { allowedOrigins: [keyPolicy.source.origin, keyPolicy.target.origin], pathPrefixes: ["/open", "/listing"] };
const keyOptions = { policy: keyPolicy, deps: { network: keyNetwork } };

it.each(["HEAD", "GET"] as const)("replays one credentialless %s and verifies the target with DNS alone", async method => {
  const limiter = memoryLimiter();
  const consume = vi.spyOn(limiter, "consume");
  const location = listing + "?campaign=spring&item=00123&tracking=sample#photos";
  const http = [reply(click, 302, { location, "set-cookie": "sample=value" }, "", method)];
  const r = await replay(http, [click + "#source"], { policy: { ...keyPolicy, method }, deps: { network: keyNetwork, limiter } });
  expect(r).toEqual({ urls: [click], result: [{
    status: "verified", reason: "canonical-location", hops: 1, listingId: "00123", canonicalUrl: listing + "?item=00123",
  }] });
  expect(consume.mock.calls).toEqual(keyNetwork.allowedOrigins.map(base => [scope.ownerId, scope.definitionId, base]));
  expect(lookup.mock.calls.map(([host]) => host)).toEqual(["click.news.example.com", "listings.example.org"]);
});

it("resolves a relative Location and encodes allowlisted query values in policy order", async () => {
  const policy = { ...keyPolicy, target: { ...keyPolicy.target, origin: keyPolicy.source.origin },
    key: { ...keyPolicy.key, format: "alnum" as const }, canonicalQuery: ["item", "section"] };
  const r = await replay([redirect(click, "/listing?section=a%26b&other=2&item=A1")], [click], { ...keyOptions, policy });
  expect(r.result[0]).toMatchObject({ listingId: "A1", canonicalUrl: keyPolicy.source.origin + "/listing?item=A1&section=a%26b" });
  expect(r.urls).toEqual([click]);
});

it.each([
  [listing + "?other=1", "keyMissing"], [listing + "?item=1&%69tem=1", "keyRepeated"],
  [listing + "?item=1A", "keyFormat"], [listing + "?item=", "keyFormat"],
  [listing + "?item=%EF%BC%91", "keyFormat"], [listing + "?item=" + "1".repeat(65), "keyFormat"],
  [keyPolicy.source.origin + "/listing?item=1", "targetMismatch"], [listing + "/sub?item=1", "targetMismatch"],
  ["https://other.example.org/listing?item=1", "targetMismatch"], [keyPolicy.target.origin + "/open?item=1", "targetMismatch"],
  ["https://127.0.0.1/listing?item=1", "refused"], ["http://listings.example.org/listing?item=1", "refused"],
  ["https://@click.news.example.com/open?item=1", "refused"], [click + "#loop", "refused"],
])("rejects an invalid query-key Location without fetching it (%#)", async (location, reason) => {
  const r = await replay([redirect(click, location)], [click], keyOptions);
  expect(r).toEqual({ urls: [click], result: [{ status: reason === "refused" ? "refused" : "unverified", reason, hops: 1 }] });
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("requires the exact source endpoint before charging quotas or contacting DNS", async () => {
  const limiter = memoryLimiter();
  const consume = vi.spyOn(limiter, "consume");
  const links = [listing, keyPolicy.target.origin + "/open", keyPolicy.source.origin + "/listing", click + "/sub", click + "ed"];
  const r = await replay([], links, { ...keyOptions, deps: { ...keyOptions.deps, limiter } });
  expect(r.result).toEqual(links.map(() => ({ status: "refused", reason: "refused", hops: 0 })));
  expect(consume).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
});

it.each([[200, "notRedirect"], [302, "targetMismatch"]] as const)("requires redirect status and Location (%i)", async (status, reason) => {
  expect((await replay([reply(click, status)], [click], keyOptions)).result).toEqual([{ status: "unverified", reason, hops: 0 }]);
});

it("refuses private target DNS and reports DNS failure without exposing the URL or key", async () => {
  const http = [redirect(click, listing + "?item=123")];
  const publicRecord = [{ family: 4, address: "93.184.216.34" }];
  lookup.mockResolvedValueOnce(publicRecord).mockResolvedValueOnce([{ family: 4, address: "127.0.0.1" }]);
  expect((await replay(http, [click], keyOptions)).result).toEqual([{ status: "refused", reason: "refused", hops: 1 }]);
  lookup.mockResolvedValueOnce(publicRecord).mockRejectedValueOnce(new Error("remote detail"));
  expect((await replay(http, [click], keyOptions)).result).toEqual([{ status: "unverified", reason: "network", hops: 1 }]);
});

it("shares the run budget and cached result across query-key links", async () => {
  const r = await replay([redirect(click, listing + "?item=1")], [click, click, click + "?next=2"], {
    ...keyOptions, deps: { network: { ...keyNetwork, maxRequestsPerRun: 1 } },
  });
  expect(r.urls).toEqual([click]);
  expect(r.result.map(({ reason }) => reason)).toEqual(["canonical-location", "canonical-location", "budget"]);
});

it("fails closed before source DNS if the limiter denies or cannot check the request", async () => {
  for (const [consume, reason] of [
    [vi.fn().mockResolvedValue(false), "rateLimited"], [vi.fn().mockRejectedValue(new Error("limiter detail")), "refused"],
  ] as const) {
    const r = await replay([], [click], { ...keyOptions, deps: { network: keyNetwork, limiter: { consume } } });
    expect(r.result).toEqual([{ status: "refused", reason, hops: 0 }]);
    expect(consume).toHaveBeenCalledWith(scope.ownerId, scope.definitionId, keyPolicy.source.origin);
  }
  expect(lookup).not.toHaveBeenCalled();
});

it("enforces the opt-in GET byte cap before accepting a Location", async () => {
  const http = [reply(click, 302, { location: listing + "?item=1", "content-length": "8193" }, "", "GET")];
  const r = await replay(http, [click], { ...keyOptions, policy: { ...keyPolicy, method: "GET" } });
  expect(r).toEqual({ urls: [click], result: [{ status: "refused", reason: "refused", hops: 0 }] });
  expect(lookup).toHaveBeenCalledTimes(1);
});

it.each(["owner", "definition", "destination"] as const)("enforces the %s quota before target DNS", async quota => {
  const limiter = memoryLimiter({ owner: 16, definition: 16, destination: 16, [quota]: 1 });
  if (quota === "destination") await limiter.consume("owner-b", "definition-b", keyPolicy.target.origin);
  const r = await replay([redirect(click, listing + "?item=1")], [click], { ...keyOptions, deps: { network: keyNetwork, limiter } });
  expect(r).toEqual({ urls: [click], result: [{ status: "refused", reason: "rateLimited", hops: 1 }] });
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("validates the query-key definition while preview stays offline", () => {
  const def = { ...definition, match: { origin: keyPolicy.source.origin, pathPrefix: "/open" }, network: keyNetwork };
  const input = { kind: "crawler" as const, url: click, body: "one" };
  expect(runDefinitionPreview({ ...def, resolveLinks: { ...helper, params: keyPolicy } }, input))
    .toEqual(runDefinitionPreview(def, input));
  expect(lookup).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});

it.each([
  { maxRedirects: 2 }, { source: { ...keyPolicy.source, path: "/open/*" } },
  { target: { ...keyPolicy.target, path: "/outside" } }, { source: { ...keyPolicy.source, origin: "https://other.example.org" } },
  { key: { ...keyPolicy.key, format: "[0-9]+" } }, { key: { ...keyPolicy.key, cardinality: "first" } },
  { canonicalQuery: [] }, { canonicalQuery: ["other"] }, { canonicalQuery: ["item", "item"] }, { canonicalQuery: ["item", "*"] },
  { allowedHosts: ["example.com"] }, { maxHops: 1 }, { headers: {} },
])("rejects invalid or mixed query-key policies before I/O (%#)", patch => {
  expect(() => validateDefinition({ ...definition, network: keyNetwork,
    resolveLinks: { ...helper, params: { ...keyPolicy, ...patch } } })).toThrow("/resolveLinks/params");
});

it("honors the lower network redirect cap and rejects partial query policies on a chain", () => {
  expect(() => registry.resolveRedirects.compile(keyPolicy, "/params", { ...keyNetwork, maxRedirects: 0 })).toThrow("/maxRedirects");
  expect(() => validateDefinition({ ...definition, resolveLinks: { ...helper, params: { ...params, key: keyPolicy.key } } }))
    .toThrow("/resolveLinks/params");
});

const embedded = { origin, pathPrefix: "/jump/" };
const policy = { ...params, method: "GET" as const, embeddedDestination: embedded,
  canonical: { origin: listings, paths: ["/item/{id}", "/jump/{id}"] } };
const wrap = (target: string) => origin + "/jump/" + encodeURIComponent(target).replace("https%3A", "https:") + "/1/sample=";

it("verifies both embedded templates offline, charging scoped quotas and discarding tracker data", async () => {
  const rent = listings + "/jump/B";
  const links = [wrap(final + "?campaign=x"), wrap(rent), wrap(rent), wrap(listings + "/item/C")];
  const limiter = memoryLimiter({ destination: 2, definition: 8, owner: 8 });
  const { result, urls } = await replay([], links, { policy, deps: { limiter } });
  expect(result.map(r => [r.reason, r.canonicalUrl])).toEqual([["canonical-location", final], ["canonical-location", rent],
    ["canonical-location", rent], ["rate-limit", undefined]]);
  expect(urls).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it("refuses forbidden, malformed and ambiguous decoded paths before DNS or GET", async () => {
  const links = [wrap(listings + "/item/unsubscribe"), wrap(listings + "/item/manage/../AB-123"),
    wrap(listings + "/item/login"), wrap(listings + "/item/%2flogin"), wrap("https://example.org/item/A"),
    wrap("https://example.org@" + new URL(listings).host + "/item/A"), origin + "/jump/https:%zz",
    wrap("https://127.0.0.1/item/A"), wrap("http://list.example.com/item/A"), wrap(listings + ":444/item/A"),
    wrap(""), wrap("<a>"), origin + "/jump/../item/start", "x".repeat(4097)];
  const { result, urls } = await replay([], links, { policy });
  expect(result.every(r => r.status === "refused" && !r.canonicalUrl)).toBe(true);
  expect(urls).toEqual([]);
  expect(lookup).not.toHaveBeenCalled();
});

it("resolves an allowed noncanonical embedded target through bounded credentialless GETs", async () => {
  const noncanonical = origin + "/item/start";
  const { result, urls } = await replay([reply(noncanonical, 302, { location: final }, "", "GET"), reply(final, 200, {}, "", "GET")],
    [wrap(noncanonical)], { policy });
  expect(result[0]).toMatchObject({ status: "verified", id: "AB-123", canonicalUrl: final, hops: 1 });
  expect(urls).toEqual([noncanonical, final]);
});

it("uses GET for a noncanonical embedded destination even without an explicit method", async () => {
  const target = origin + "/item/start";
  const { method: _method, ...implicit } = policy;
  const { result, urls } = await replay([reply(target, 302, { location: final }, "", "GET"), reply(final, 200, {}, "", "GET")],
    [wrap(target)], { policy: implicit });
  expect(urls).toEqual([target, final]);
  expect(result[0].canonicalUrl).toBe(final);
  await expect(replay([], [], { policy: { ...policy, method: "HEAD" } })).rejects.toThrow();
});

it("normalizes the wrapper authority while matching its path prefix literally", async () => {
  const upper = wrap(final).replace(origin, "https://EXAMPLE.COM:443");
  const { result } = await replay([], [upper, upper.replace("/jump/", "/Jump/")], { policy });
  expect(result.map(r => r.reason)).toEqual(["canonical-location", "outside-policy"]);
  expect(lookup).not.toHaveBeenCalled();
});
