import { isIP } from "node:net";
import type { safeFetch } from "../lib/ssrf.js";
import type { Network } from "./types.js";
import { invalid } from "./limits.js";
import { checkShape } from "./schema.js";

const caps = { maxBytes: 1_048_576, maxRedirects: 3, timeoutMs: 10_000, maxRequestsPerRun: 16 };
export type NetworkPolicy = Required<Network>;

export function domain(host: string) {
  return host.length <= 253 && host.includes(".") && host.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function origin(value: string, path: string) {
  if (!/^https:\/\/[a-z0-9.-]+(?::443)?\/?$/i.test(value)) invalid(path, "expected exact HTTPS origin");
  let url: URL;
  try { url = new URL(value); } catch { invalid(path, "invalid origin"); }
  const host = url.hostname;
  if (!domain(host) || isIP(host) || /\.(?:internal|localhost|local)$/.test(host)) invalid(path, "expected public DNS hostname");
  return url.origin;
}

export function validPath(path: string, glob = false) {
  if (!path.startsWith("/") || path.includes("//")) return false;
  return path.split("/").every(segment => (glob && segment === "*") ||
    (segment !== "." && segment !== ".." && /^[a-zA-Z0-9._~-]*$/.test(segment)));
}

// Prefixes end at a segment boundary. /list does not grant access to /listing.
export function pathMatches(path: string, prefix: string) {
  return path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : prefix + "/");
}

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

export function httpsUrl(value: string, base?: string): URL | undefined {
  if (typeof value !== "string" || !value || value.length > 4096 || /[\s\\\p{Cc}]/u.test(value)) return;
  // URL canonicalization erases empty userinfo and may repair malformed schemes.
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value) &&
      !/^https:\/\/[a-z0-9.-]+(?::443)?(?:[/?#]|$)/i.test(value)) return;
  try {
    const url = new URL(value, base);
    origin(url.origin, "");
    if (url.href.length > 4096 || url.username || url.password || !validPath(url.pathname)) return;
    return url;
  } catch { return; }
}

export function allowedUrl(policy: NetworkPolicy | undefined, value: string, base?: string): URL | undefined {
  function allowed(url?: URL) {
    return url && policy?.allowedOrigins.includes(url.origin) && policy.pathPrefixes.some(p => pathMatches(url.pathname, p));
  }
  if (base !== undefined && !allowed(httpsUrl(base))) return;
  const url = httpsUrl(value, base);
  if (allowed(url)) return url;
}

// safeFetch has no per-redirect policy callback. Hand it one approved hop only.
// A future caller must revalidate Location and debit its request/redirect budget.
export function safeFetchOptions(network: unknown, destination: string): NonNullable<Parameters<typeof safeFetch>[1]> {
  const policy = normalizeNetwork(network);
  if (!allowedUrl(policy, destination)) invalid("/network", "destination outside policy");
  return { method: "GET", credentials: "omit", redirect: "manual", maxRedirects: 0,
    maxBytes: policy.maxBytes, timeoutMs: policy.timeoutMs };
}
