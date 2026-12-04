import { isNativePodcastHost, podcastApiOrigin } from "./publicOrigins.js";
const FEED_PATH = /^\/api\/podcast\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function publicPodcastFeedUrl(token: string): string {
  return `${podcastApiOrigin()}/api/podcast/${encodeURIComponent(token)}`;
}

export function publicPodcastEnclosureUrl(digestId: string, proof: string): string {
  return `${podcastApiOrigin()}/api/podcast/audio/${encodeURIComponent(digestId)}/${encodeURIComponent(proof)}`;
}

/** Repair clients that saved the old RSS self-link. This is a redirect only:
 * no database lookup, token-validity oracle, feed body or origin bypass. */
export function legacyPodcastRedirect(method: string, requestUrl: string): string | null {
  if (method !== "GET" && method !== "HEAD") return null;
  try {
    const url = new URL(requestUrl);
    // Cloud Run terminates TLS before Node. Hono reconstructs an http: URL
    // from that internal socket, even for a public HTTPS request. The fixed
    // redirect destination above remains HTTPS; never trust forwarded schemes.
    if (!["http:", "https:"].includes(url.protocol) || !isNativePodcastHost(url) || url.username || url.password
      || !FEED_PATH.test(url.pathname)) return null;
    // Deliberately drop all query/forwarding parameters; destination is fixed.
    return publicPodcastFeedUrl(url.pathname.slice("/api/podcast/".length));
  } catch {
    return null; // Misconfiguration still fails closed at the origin gate.
  }
}
