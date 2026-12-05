import { invalid } from "./limits.js";
import type { Network } from "./types.js";

export function domain(host: string) {
  return host.length <= 253 && host.includes(".") && host.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function origin(value: string, path: string) {
  if (!/^https:\/\/[a-z0-9.-]+(?::443)?\/?$/i.test(value)) invalid(path, "expected exact HTTPS origin");
  let url: URL;
  try { url = new URL(value); } catch { invalid(path, "invalid origin"); }
  const host = url.hostname;
  // URL canonicalizes IPv4 to four decimal octets. The DNS grammar excludes IPv6.
  if (!domain(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host) || /\.(?:internal|localhost|local)$/.test(host)) invalid(path, "expected public DNS hostname");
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

// Match literal HTTPS authorities, including URLs copied into captions. The
// path is irrelevant for display. This predicate never authorizes a request.
export function containsPolicyUrl(value: unknown, policy?: Pick<Network, "allowedOrigins">) {
  if (typeof value !== "string") return false;
  for (const [authority] of value.matchAll(/https:\/\/[^\s/?#<>"'()[\],;]+/gi)) {
    const url = URL.parse(authority);
    if (url && (!policy || policy.allowedOrigins.some(raw => URL.parse(raw)?.origin === url.origin))) return true;
  }
  return false;
}

export function allowedUrl(policy: Pick<Network, "allowedOrigins" | "pathPrefixes"> | undefined, value: string, base?: string): URL | undefined {
  function allowed(url?: URL) {
    return url && policy?.allowedOrigins.includes(url.origin) && policy.pathPrefixes.some(p => pathMatches(url.pathname, p));
  }
  if (base !== undefined && !allowed(httpsUrl(base))) return;
  const url = httpsUrl(value, base);
  if (allowed(url)) return url;
}
