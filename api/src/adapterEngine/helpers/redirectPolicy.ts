import { invalid } from "../limits.js";
import { allowedUrl, domain, normalizeNetwork, origin, validPath } from "../network.js";
import { checkShape } from "../schema.js";
import type { Network } from "../types.js";
import type { ResolveRedirectsParams } from "./types.js";

function forbiddenPattern(pattern: string, path: string) {
  const lower = pattern.toLowerCase();
  if (!lower.includes("*")) {
    if (!/^[a-z0-9._~/-]+$/.test(lower)) invalid(path, "expected a literal path substring");
    return (pathname: string) => pathname.includes(lower);
  }
  if (!validPath(pattern, true)) invalid(path, "expected a path glob with whole-segment wildcards");
  const glob = lower.split("/");
  return (pathname: string) => {
    const segments = pathname.split("/");
    return segments.length === glob.length && glob.every((part, i) =>
      part === "*" ? !!segments[i] : segments[i] === part);
  };
}

function canonicalMatcher(template: ResolveRedirectsParams["canonical"], hosts: Set<string>, path: string) {
  if (!template) return () => undefined;
  const base = origin(template.origin, path + "/origin");
  if (!hosts.has(new URL(base).hostname)) invalid(path + "/origin", "canonical host outside resolver policy");
  const parts = template.path.split("/");
  const slot = parts.indexOf("{id}");
  if (slot < 0 || !validPath(template.path.replace("{id}", "id"))) {
    invalid(path + "/path", "expected a literal path with one {id} segment");
  }
  return (url: URL) => {
    if (url.origin !== base) return;
    const segments = url.pathname.split("/");
    if (segments.length !== parts.length || !parts.every((part, i) => i === slot || part === segments[i])) return;
    const id = segments[slot];
    if (/^[A-Za-z0-9-]{1,64}$/.test(id)) return { canonicalUrl: base + url.pathname, id };
  };
}

export function redirectPolicy(params: ResolveRedirectsParams, path: string, network: Network) {
  checkShape(params, "resolveRedirectsParams", path);
  const policy = normalizeNetwork(network);
  const hosts = new Set(params.allowedHosts.map((host, i) => {
    if (!domain(host) || !policy.allowedOrigins.includes("https://" + host.toLowerCase())) {
      invalid(path + "/allowedHosts/" + i, "expected an exact hostname in network.allowedOrigins");
    }
    return host.toLowerCase();
  }));
  const forbidden = params.forbiddenPathPatterns.map((pattern, i) =>
    forbiddenPattern(pattern, path + "/forbiddenPathPatterns/" + i));
  const maxHops = params.maxHops ?? policy.maxRedirects;
  if (maxHops > policy.maxRedirects) invalid(path + "/maxHops", "exceeds network.maxRedirects");
  if (params.acceptFinalLocationAtLimit && !params.canonical) invalid(path + "/canonical", "required to accept unfetched Location");
  const canonical = canonicalMatcher(params.canonical, hosts, path + "/canonical");
  function destination(value: string, base?: string) {
    const url = allowedUrl(policy, value, base);
    if (!url || !hosts.has(url.hostname)) return "outside-policy" as const;
    const pathname = url.pathname.toLowerCase();
    if (forbidden.some(matches => matches(pathname))) return "forbidden-path" as const;
    url.hash = ""; // Fragments never identify a distinct HTTP request.
    return url;
  }
  return { policy, destination, canonical, requireCanonical: !!params.canonical, method: params.method ?? "HEAD",
    maxHops, acceptAtLimit: params.acceptFinalLocationAtLimit === true };
}
