import { assertSafeUrl, safeFetch, SsrfError } from "../../lib/ssrf.js";
import { invalid, limits } from "../limits.js";
import { safeFetchOptions } from "../network.js";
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
    "network-error" | "http-status" | "missing-location" | "canonical-mismatch";
  hops: number;
  finalUrl?: string;
  canonicalUrl?: string;
  id?: string;
}
export type ResolveBatch = (links: readonly string[], deps: RunDeps) => Promise<LinkResult[]>;
type Policy = ReturnType<typeof redirectPolicy>;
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
  if (plan.method === "GET" && response.ok) await response.arrayBuffer(); // Transport bounds decoded bytes and time.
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

async function resolveOne(link: string, plan: Policy, debit: (url: URL, http: boolean) => Promise<LinkResult["reason"] | undefined>): Promise<LinkResult> {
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
      const limited = await debit(current, !unfetched);
      if (limited) return { status: limited === "limiter-error" ? "unverified" : "refused", reason: limited, hops };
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

export function compileResolver(params: ResolveRedirectsParams, path: string, network: Network): ResolveBatch {
  const plan = redirectPolicy(params, path, network);
  return async (links, { limiter, ownerId, definitionId }) => {
    if (!Array.isArray(links) || links.length > limits.items) invalid("/links", "expected at most 500 links");
    if (!ownerId || !definitionId) invalid("/scope", "expected an authenticated owner and definition");
    let requests = 0;
    async function debit(url: URL, http: boolean): Promise<LinkResult["reason"] | undefined> {
      if (http && requests >= plan.policy.maxRequestsPerRun) return "request-limit";
      try {
        if (await withDeadline(limiter.consume(ownerId, definitionId, url.origin), plan.policy.timeoutMs) !== true) return "rate-limit";
      } catch { return "limiter-error"; }
      if (http) requests++;
    }
    const cache = new Map<string, LinkResult>();
    const results: LinkResult[] = [];
    for (const link of [...links]) {
      if (typeof link !== "string" || link.length > limits.value) {
        results.push({ status: "refused", reason: "outside-policy", hops: 0 });
        continue;
      }
      let result = cache.get(link);
      if (!result) {
        result = await resolveOne(link, plan, debit);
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
