import { assertSafeUrl, safeFetch, SsrfError } from "../../lib/ssrf.js";
import { invalid, limits } from "../limits.js";
import { httpsUrl, safeFetchOptions } from "../network.js";
import type { Network } from "../types.js";
import { redirectPolicy } from "./redirectPolicy.js";
import type { ResolveRedirectsParams } from "./types.js";

export interface ResolverLimiter {
  // Atomically debit the owner, definition and destination quotas before network I/O.
  consume(ownerId: string, definitionId: string, origin: string): Promise<boolean>;
}
interface RunDeps {
  ownerId: string;
  definitionId: string;
  limiter: ResolverLimiter;
}
export interface ResolverDeps extends RunDeps { network: Network }
export interface LinkResult {
  status: "verified" | "unverified" | "refused";
  reason: "ok" | "canonical-location" | "outside-policy" | "forbidden-path" | "loop" | "hop-limit" |
    "request-limit" | "rate-limit" | "limiter-error" | "unsafe-address" | "size" | "timeout" | "dns" |
    "network-error" | "http-status" | "missing-location" | "canonical-mismatch" |
    "notRedirect" | "targetMismatch" | "keyMissing" | "keyRepeated" | "keyFormat" | "budget" | "rateLimited" | "network" | "refused";
  hops: number;
  finalUrl?: string;
  canonicalUrl?: string;
  id?: string;
  listingId?: string;
}
export type ResolveBatch = (links: readonly string[], deps: RunDeps) => Promise<LinkResult[]>;
type Policy = ReturnType<typeof redirectPolicy>;
type Debit = (url: URL, http: boolean, hops: number) => Promise<LinkResult | undefined>;
const redirects = new Set([301, 302, 303, 307, 308]);
const getByteLimit = 8192;

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SsrfError("Deadline exceeded", "timeout")), ms);
    })]);
  } finally { clearTimeout(timer); }
}

async function fetchHop(url: URL, plan: Policy) {
  const options = safeFetchOptions(plan.policy, url.href);
  if (plan.method === "GET") options.maxBytes = Math.min(options.maxBytes, getByteLimit);
  // Fresh headers on every hop. Neither caller nor response headers are forwarded.
  const response = await safeFetch(url.href, { ...options, method: plan.method, headers: {} });
  if (plan.mode === "chain" && plan.method === "GET" && response.ok) await response.arrayBuffer(); // Transport bounds decoded bytes and time.
  else await response.body?.cancel();
  return response;
}

function remoteError(error: unknown, hops: number): LinkResult {
  if (error instanceof SsrfError) {
    if (error.code === "unsafe") return { status: "refused", reason: "unsafe-address", hops };
    return { status: error.code === "size" ? "refused" : "unverified", reason: error.code, hops };
  }
  return { status: "unverified", reason: "network-error", hops };
}

async function resolveChain(link: string, plan: Extract<Policy, { mode: "chain" }>, debit: Debit): Promise<LinkResult> {
  let current = plan.destination(link);
  const visited = new Set<string>();
  let hops = 0;
  try {
    while (true) {
      if (typeof current === "string") return { status: "refused", reason: current, hops };
      if (visited.has(current.href)) return { status: "refused", reason: "loop", hops };
      visited.add(current.href);
      const unfetched = hops > plan.maxHops;
      const canonical = plan.canonical(current);
      if (unfetched && !(plan.acceptAtLimit && canonical)) return { status: "refused", reason: "hop-limit", hops };
      const limited = await debit(current, !unfetched, hops);
      if (limited) return limited;
      if (unfetched) {
        await withDeadline(assertSafeUrl(current.href), plan.policy.timeoutMs);
        return { status: "verified", reason: "canonical-location", hops, finalUrl: current.href, ...canonical };
      }
      const response = await fetchHop(current, plan);
      if (response.ok) {
        if (plan.requireCanonical && !canonical) return { status: "unverified", reason: "canonical-mismatch", hops };
        return { status: "verified", reason: "ok", hops, finalUrl: current.href, ...canonical };
      }
      if (!redirects.has(response.status)) return { status: "unverified", reason: "http-status", hops };
      const location = response.headers.get("location");
      if (!location) return { status: "unverified", reason: "missing-location", hops };
      current = plan.destination(location, current.href);
      hops++;
    }
  } catch (error) { return remoteError(error, hops); }
}

async function resolveKey(link: string, plan: Extract<Policy, { mode: "key" }>, debit: Debit): Promise<LinkResult> {
  const source = httpsUrl(link);
  if (!source || source.origin + source.pathname !== plan.source) return { status: "refused", reason: "refused", hops: 0 };
  source.hash = "";
  let hops = 0;
  try {
    const limited = await debit(source, true, hops);
    if (limited) return limited;
    const response = await fetchHop(source, plan);
    if (!redirects.has(response.status)) return { status: "unverified", reason: "notRedirect", hops };
    const location = response.headers.get("location");
    if (!location) return { status: "unverified", reason: "targetMismatch", hops };
    hops++;
    const target = httpsUrl(location, source.href);
    if (!target) return { status: "refused", reason: "refused", hops };
    target.hash = "";
    if (target.href === source.href) return { status: "refused", reason: "refused", hops };
    if (target.origin + target.pathname !== plan.target) return { status: "unverified", reason: "targetMismatch", hops };
    const canonical = plan.canonical(target);
    if (typeof canonical === "string") {
      return { status: canonical === "refused" ? "refused" : "unverified", reason: canonical, hops };
    }
    const dnsLimit = await debit(target, false, hops);
    if (dnsLimit) return dnsLimit;
    await withDeadline(assertSafeUrl(target.href), plan.policy.timeoutMs);
    return { status: "verified", reason: "canonical-location", hops, ...canonical };
  } catch (error) {
    if (error instanceof SsrfError && (error.code === "unsafe" || error.code === "size")) {
      return { status: "refused", reason: "refused", hops };
    }
    return { status: "unverified", reason: "network", hops };
  }
}

export function compileResolver(params: ResolveRedirectsParams, path: string, network: Network): ResolveBatch {
  const plan = redirectPolicy(params, path, network);
  return async (links, { limiter, ownerId, definitionId }) => {
    if (!Array.isArray(links) || links.length > limits.items) invalid("/links", "expected at most 500 links");
    if (!ownerId || !definitionId) invalid("/scope", "expected an authenticated owner and definition");
    let requests = 0;
    async function debit(url: URL, http: boolean, hops: number): Promise<LinkResult | undefined> {
      if (http && requests >= plan.policy.maxRequestsPerRun) {
        return { status: "refused", reason: plan.mode === "key" ? "budget" : "request-limit", hops };
      }
      try {
        if (await withDeadline(limiter.consume(ownerId, definitionId, url.origin), plan.policy.timeoutMs) !== true) {
          return { status: "refused", reason: plan.mode === "key" ? "rateLimited" : "rate-limit", hops };
        }
      } catch {
        if (plan.mode === "key") return { status: "refused", reason: "refused", hops };
        return { status: "unverified", reason: "limiter-error", hops };
      }
      if (http) requests++;
    }
    const cache = new Map<string, LinkResult>();
    const results: LinkResult[] = [];
    for (const link of [...links]) {
      if (typeof link !== "string" || link.length > limits.value) {
        results.push({ status: "refused", reason: plan.mode === "key" ? "refused" : "outside-policy", hops: 0 });
        continue;
      }
      let result = cache.get(link);
      if (!result) {
        result = plan.mode === "key" ? await resolveKey(link, plan, debit) : await resolveChain(link, plan, debit);
        cache.set(link, result);
      }
      results.push({ ...result });
    }
    return results;
  };
}

export function resolveLinks(links: readonly string[], params: ResolveRedirectsParams, deps: ResolverDeps) {
  return compileResolver(params, "/resolveLinks/params", deps.network)(links, deps);
}
