import { limits } from "./limits.js";
import { allowedUrl } from "./urls.js";
import type { Definition, Network } from "./types.js";

function hasDotSegment(path: string) {
  return path.split("/").some(segment => /^(?:\.|%2e){1,2}$/i.test(segment));
}

// Only the first opaque path segment carries the destination. The wrapper is
// observation data and is never handed to the transport or the card renderer.
export function trackerUrl(value: string, prefix?: string): string | null | undefined {
  if (!prefix || typeof value !== "string" || value.length > limits.value || /[\s\\\p{Cc}]/u.test(value)) return;
  const authority = /^https:\/\/([a-z0-9.-]+)(?::443)?(?=\/)/i.exec(value);
  if (!authority) return;
  const normalized = "https://" + authority[1].toLowerCase() + value.slice(authority[0].length);
  if (!normalized.startsWith(prefix)) return;
  if (hasDotSegment(normalized.slice(prefix.length).split(/[?#]/, 1)[0])) return null;
  return normalized;
}

// A malformed wrapper cannot fall through to URL's path normalization.
export function extractedUrl(policy: Network, value: string, base?: string, prefix?: string) {
  const wrapper = trackerUrl(value, prefix);
  return wrapper === undefined ? allowedUrl(policy, value, base)?.href : wrapper ?? undefined;
}

export function unpackDestination(value: string, prefix: string): string | undefined {
  const segment = value.slice(prefix.length).split(/[/?#]/, 1)[0];
  try {
    const decoded = decodeURIComponent(segment);
    // Check the literal path before URL normalization can discard a segment.
    const path = decoded.split(/[?#]/, 1)[0].slice("https://".length);
    if (hasDotSegment(path)) return;
    if (/^https:\/\//i.test(decoded)) return decoded;
  } catch { /* Invalid percent encoding is an input mismatch. */ }
}

// Prefer the declared detail anchor over the primary link for listing resolution.
export function listingLinkField(def: Definition) {
  return (def.fields.find(f => f.type === "url" && f.name === "detailLink") ??
    def.fields.find(f => f.type === "url" && f.name === "link"))?.name;
}

export function trackerField(def: Definition) {
  const params = def.resolveLinks?.params;
  if (!params || !("embeddedDestination" in params) || !params.embeddedDestination) return;
  const { origin, pathPrefix } = params.embeddedDestination;
  return { name: listingLinkField(def) ?? "link", prefix: new URL(origin).origin + pathPrefix };
}
