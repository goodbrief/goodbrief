import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { assertSafeUrl, safeFetch, SsrfError } from "../lib/ssrf.js";
import { identity } from "./identity.js";
import { resolveListingCards, resolvedPreview, usesListingResolver, type CardResolutions } from "./listingLinks.js";
import { validateDefinition } from "./validate.js";
import { processNextRun } from "./worker.js";
import type { PreviewResult } from "./types.js";
import layouts from "./examples/saved-search-alerts/layouts.definition.json" with { type: "json" };

vi.mock("../lib/ssrf.js", async original => ({ ...await original<object>(), safeFetch: vi.fn(), assertSafeUrl: vi.fn() }));
const def = validateDefinition(layouts);
const origin = "https://track.example.com";
const target = "https://listings.example.com/listing";
const link = origin + "/open?card=first";
const other = origin + "/open?card=second";
const limiter = { consume: vi.fn(async () => true), consumeDns: vi.fn(async () => true) };
const hop = vi.mocked(safeFetch);
const redirect = () => new Response(null, { status: 302, headers: { location: target + "?item=42" } });
beforeEach(() => {
  vi.resetAllMocks();
  hop.mockImplementation(async () => redirect());
  limiter.consume.mockResolvedValue(true);
  limiter.consumeDns.mockResolvedValue(true);
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

function preview(...links: string[]): PreviewResult {
  // A selected card can have a sparse index and an untrusted ID in the message.
  return { items: links.map(detailLink => ({ detailLink, listingId: "forged" })), identityKeys: links.map(() => null),
    cardIndices: links.map((_, i) => i + 2), rejected: [], warnings: [] };
}
function resolve(input: PreviewResult, previous: CardResolutions = {}, attempt = 1) {
  return resolveListingCards(def, input, previous, attempt, "owner", "definition", limiter);
}

it("uses one credentialless GET for duplicate links, checks target DNS, and counts each sighting", async () => {
  const input = preview(link, link);
  const run = await resolve(input);
  expect(run.counts).toMatchObject({ resolved: 2, unresolved: 0, retried: 0 });
  expect(hop).toHaveBeenCalledTimes(1);
  expect(hop).toHaveBeenCalledWith(link, expect.objectContaining({
    method: "GET", credentials: "omit", redirect: "manual", headers: {}, maxRedirects: 0, maxBytes: 8192,
  }));
  expect(limiter.consume).toHaveBeenCalledWith("owner", "definition", origin);
  expect(limiter.consumeDns).toHaveBeenCalledWith("owner", "definition", new URL(target).origin);
  expect(assertSafeUrl).toHaveBeenCalledWith(target + "?item=42");
  const key = identity(["listingId"], { listingId: "42" });
  expect(resolvedPreview(def, input, run.cards, () => 0)).toMatchObject({
    identityKeys: [key, key], cardIndices: [2, 3], statistics: { inventory: 1, observations: 2 },
  });
  hop.mockClear();
  expect((await resolve(input, run.cards)).cards).toEqual(run.cards);
  expect(hop).not.toHaveBeenCalled();
});

it("keeps a refused link pending even when the card claims an ID", async () => {
  const input = preview("https://other.example.com/open");
  const run = await resolve(input);
  expect(run.retry).toBeUndefined();
  expect(run.counts).toMatchObject({ resolved: 0, unresolved: 1, retried: 0, linkFailures: { policy: 1 } });
  expect(resolvedPreview(def, input, run.cards, () => 0)).toMatchObject({ identityKeys: [null], cardIndices: [2] });
  expect(resolvedPreview(def, input, run.cards, () => 0).items[0]).not.toHaveProperty("listingId");
  expect(hop).not.toHaveBeenCalled();
});

it.each([
  [() => Promise.reject(new Error("Synthetic transport failure")), "transport"],
  [() => Promise.reject(new SsrfError("Synthetic timeout", "timeout")), "transport"],
  [async () => new Response(null, { status: 503 }), "transport"],
  [async () => new Response(null, { status: 429 }), "rate_limit"],
] as const)("retains partial progress and retries a transient link", async (failure, category) => {
  const input = preview(link, other);
  hop.mockImplementationOnce(async () => redirect()).mockImplementationOnce(failure);
  const first = await resolve(input);
  expect(first.retry).toBe(category);
  expect(first.counts).toMatchObject({ resolved: 1, unresolved: 1, retried: 1, linkFailures: { [category]: 1 } });
  hop.mockClear();
  const next = await resolve(input, first.cards, 2);
  expect(next.retry).toBeUndefined();
  expect(next.counts).toMatchObject({ resolved: 2, unresolved: 0, retried: 1 });
  expect(hop.mock.calls.map(([url]) => url)).toEqual([other]);
});

it("counts exhausted destination quota failures and only schedules the first two retries", async () => {
  limiter.consumeDns.mockResolvedValue(false);
  const input = preview(link);
  let previous: CardResolutions = {};
  for (const attempt of [1, 2, 3]) {
    const run = await resolve(input, previous, attempt);
    expect(run.retry).toBe(attempt < 3 ? "rate_limit" : undefined);
    expect(run.counts).toMatchObject({ resolved: 0, unresolved: 1, retried: 1, linkFailures: { rate_limit: 1 } });
    previous = run.cards;
  }
  expect(assertSafeUrl).not.toHaveBeenCalled();
});

it("shares one deadline across cards and stops before the next DNS or GET", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const bounded = validateDefinition({ ...layouts, network: { ...layouts.network, timeoutMs: 500 } });
  hop.mockImplementationOnce(async () => {
    vi.setSystemTime(Date.now() + 501);
    return redirect();
  });
  const run = await resolveListingCards(bounded, preview(link, other), {}, 1, "owner", "definition", limiter);
  expect(run.counts).toMatchObject({ resolved: 0, retried: 2, linkFailures: { transport: 2 } });
  expect(hop).toHaveBeenCalledTimes(1);
  expect(assertSafeUrl).not.toHaveBeenCalled();
});

it("checks a canonical path ID with GET and the run budget", async () => {
  const chain = validateDefinition({ ...layouts, resolveLinks: { helper: "resolveRedirects", params: {
    allowedHosts: ["track.example.com"], forbiddenPathPatterns: [], canonical: { origin, path: "/listing/{id}" },
  } }, network: { ...layouts.network, maxRequestsPerRun: 1 } });
  const run = await resolveListingCards(chain, preview(origin + "/listing/41", origin + "/listing/42"), {},
    1, "owner", "definition", limiter);
  expect(hop).toHaveBeenCalledTimes(1);
  // The fixture redirected outside the chain's host allowlist. Neither card gets an identity.
  expect(run.counts.linkFailures.policy).toBe(2);
  hop.mockResolvedValueOnce(new Response(null, { status: 200 }));
  const verified = await resolveListingCards(chain, preview(origin + "/listing/41"), {}, 1, "owner", "definition", limiter);
  expect(verified.cards).toEqual({ 2: { value: "41", canonicalUrl: origin + "/listing/41" } });
});

it("leaves other identity definitions and the disabled worker offline", async () => {
  expect(usesListingResolver({ ...def, resolveLinks: undefined })).toBe(false);
  expect(usesListingResolver({ ...def, identity: { fields: ["detailLink"] } })).toBe(false);
  vi.stubEnv("ADAPTER_ENGINE", "off");
  expect(await processNextRun()).toEqual({ processed: false });
  expect(hop).not.toHaveBeenCalled();
});
