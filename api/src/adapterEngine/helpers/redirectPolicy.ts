import schema from "../definitionSchema.js";
import { invalid, limits } from "../limits.js";
import { allowedUrl, domain, normalizeNetwork, origin, validPath, type NetworkPolicy } from "../network.js";
import { checkShape } from "../schema.js";
import type { Network } from "../types.js";
import type { RedirectChainParams, RedirectKeyParams, ResolveRedirectsParams } from "./types.js";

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

function canonicalMatcher(template: RedirectChainParams["canonical"], hosts: Set<string>, path: string) {
  if (!template) return () => undefined;
  const base = origin(template.origin, path + "/origin");
  if (!hosts.has(new URL(base).hostname)) invalid(path + "/origin", "canonical host outside resolver policy");
  const templates = (template.paths ?? [template.path]).map(value => {
    const parts = value.split("/");
    const slot = parts.indexOf("{id}");
    if (slot < 0 || !validPath(value.replace("{id}", "id")))
      invalid(path + "/path", "expected a literal path with one {id} segment");
    return { parts, slot };
  });
  return (url: URL) => {
    if (url.origin !== base) return;
    const segments = url.pathname.split("/");
    for (const { parts, slot } of templates) {
      if (segments.length !== parts.length || !parts.every((part, i) => i === slot || part === segments[i])) continue;
      const id = segments[slot];
      if (/^[A-Za-z0-9-]{1,64}$/.test(id)) return { canonicalUrl: base + url.pathname, id };
    }
  };
}

function chainPolicy(params: RedirectChainParams, path: string, policy: NetworkPolicy) {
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
  let embeddedPrefix: string | undefined;
  if (params.embeddedDestination) {
    if (params.method === "HEAD") invalid(path + "/method", "embedded destinations require GET");
    const { origin: base, pathPrefix } = params.embeddedDestination;
    const prefix = origin(base, path + "/embeddedDestination/origin") + pathPrefix;
    const url = allowedUrl(policy, prefix);
    if (!params.canonical || !validPath(pathPrefix) || !pathPrefix.endsWith("/") || !url || !hosts.has(url.hostname) ||
        forbidden.some(matches => matches(pathPrefix.toLowerCase())))
      invalid(path + "/embeddedDestination", "expected an allowed tracker prefix ending in / and a canonical policy");
    embeddedPrefix = prefix;
  }
  const canonical = canonicalMatcher(params.canonical, hosts, path + "/canonical");
  function destination(value: string, base?: string) {
    const url = allowedUrl(policy, value, base);
    if (!url || !hosts.has(url.hostname)) return "outside-policy" as const;
    const pathname = url.pathname.toLowerCase();
    if (forbidden.some(matches => matches(pathname))) return "forbidden-path" as const;
    url.hash = ""; // Fragments never identify a distinct HTTP request.
    return url;
  }
  return { mode: "chain" as const, policy, destination, canonical, embeddedPrefix, requireCanonical: !!params.canonical,
    method: params.method ?? (embeddedPrefix ? "GET" : "HEAD"),
    maxHops, acceptAtLimit: params.acceptFinalLocationAtLimit === true };
}

function keyPolicy(params: RedirectKeyParams, path: string, policy: NetworkPolicy) {
  if (policy.maxRedirects < 1) invalid(path + "/maxRedirects", "exceeds network.maxRedirects");
  function endpoint(which: "source" | "target") {
    const entry = params[which];
    const base = origin(entry.origin, path + "/" + which + "/origin");
    if (!validPath(entry.path) || !allowedUrl(policy, base + entry.path)) {
      invalid(path + "/" + which, "expected a literal endpoint in the network policy");
    }
    return base + entry.path;
  }
  const source = endpoint("source"), target = endpoint("target");
  const { queryParam, format } = params.key;
  const names = [...params.canonicalQuery];
  const literal = /^[A-Za-z0-9._~-]+$/;
  if (!literal.test(queryParam)) invalid(path + "/key/queryParam", "expected a literal query name");
  if (!names.every(name => literal.test(name)) || new Set(names).size !== names.length || !names.includes(queryParam)) {
    invalid(path + "/canonicalQuery", "expected unique literal query names including the key");
  }
  const pattern = format === "digits" ? /^[0-9]{1,64}$/ : /^[A-Za-z0-9]{1,64}$/;
  function canonical(url: URL) {
    const values = url.searchParams.getAll(queryParam);
    if (!values.length) return "keyMissing" as const;
    if (values.length !== 1) return "keyRepeated" as const;
    const [listingId] = values;
    if (!pattern.test(listingId)) return "keyFormat" as const;
    const query = new URLSearchParams();
    for (const name of names) {
      for (const value of url.searchParams.getAll(name)) query.append(name, value);
    }
    const canonicalUrl = target + "?" + query.toString();
    if (canonicalUrl.length > limits.value) return "refused" as const;
    return { canonicalUrl, listingId };
  }
  return { mode: "key" as const, policy, method: params.method ?? "HEAD", source, target, canonical };
}

export function redirectPolicy(params: ResolveRedirectsParams, path: string, network: Network) {
  checkShape(params, "resolveRedirectsParams", path);
  const policy = normalizeNetwork(network);
  // checkShape selects oneOf by required keys. Also enforce that form's excluded properties.
  const form = schema.$defs.resolveRedirectsParams.oneOf.find(choice => choice.required.every(key => Object.prototype.hasOwnProperty.call(params, key)))!;
  for (const [name, allowed] of Object.entries(form.properties)) {
    if (!allowed && Object.prototype.hasOwnProperty.call(params, name)) invalid(path + "/" + name, "cannot mix resolver policies");
  }
  return "source" in params ? keyPolicy(params, path, policy) : chainPolicy(params, path, policy);
}
