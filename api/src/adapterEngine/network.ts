import { allowedUrl, origin, validPath } from "./urls.js";
export { allowedUrl, domain, httpsUrl, origin, pathMatches, validPath } from "./urls.js";
import type { safeFetch } from "../lib/ssrf.js";
import type { Network } from "./types.js";
import { invalid } from "./limits.js";
import { checkShape } from "./schema.js";

const caps = { maxBytes: 1_048_576, maxRedirects: 3, timeoutMs: 10_000, maxRequestsPerRun: 16 };
export type NetworkPolicy = Required<Network>;

export function normalizeNetwork(value: unknown): NetworkPolicy {
  checkShape(value, "network");
  const n = value as Network;
  const allowedOrigins = n.allowedOrigins.map((v, i) => origin(v, "/network/allowedOrigins/" + i));
  n.pathPrefixes.forEach((v, i) => { if (!validPath(v)) invalid("/network/pathPrefixes/" + i, "invalid literal path prefix"); });
  return {
    allowedOrigins: [...new Set(allowedOrigins)], pathPrefixes: [...new Set(n.pathPrefixes)],
    maxBytes: Math.min(n.maxBytes ?? caps.maxBytes, caps.maxBytes),
    maxRedirects: Math.min(n.maxRedirects ?? caps.maxRedirects, caps.maxRedirects),
    timeoutMs: Math.min(n.timeoutMs ?? caps.timeoutMs, caps.timeoutMs),
    maxRequestsPerRun: Math.min(n.maxRequestsPerRun ?? caps.maxRequestsPerRun, caps.maxRequestsPerRun),
  };
}

// safeFetch has no per-redirect policy callback. Hand it one approved hop only.
// A future caller must revalidate Location and debit its request/redirect budget.
export function safeFetchOptions(network: unknown, destination: string): NonNullable<Parameters<typeof safeFetch>[1]> {
  const policy = normalizeNetwork(network);
  if (!allowedUrl(policy, destination)) invalid("/network", "destination outside policy");
  return { method: "GET", credentials: "omit", redirect: "manual", maxRedirects: 0,
    maxBytes: policy.maxBytes, timeoutMs: policy.timeoutMs };
}
