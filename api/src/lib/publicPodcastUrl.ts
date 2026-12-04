const PUBLIC_ORIGIN = "https://api-app.goodbrief.co";
const FEED_PATH = /^\/api\/podcast\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Public feed credentials must never be sent to a request-supplied host. */
function publicPodcastOrigin(): string {
  const base = new URL(process.env.API_BASE_URL || PUBLIC_ORIGIN);
  const local = process.env.NODE_ENV !== "production" && base.protocol === "http:"
    && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if ((!local && base.origin !== PUBLIC_ORIGIN) || base.username || base.password
    || base.pathname !== "/" || base.search || base.hash) {
    throw new Error("Invalid public podcast API origin");
  }
  return base.origin;
}

export function publicPodcastFeedUrl(token: string): string {
  return `${publicPodcastOrigin()}/api/podcast/${encodeURIComponent(token)}`;
}

export function publicPodcastEnclosureUrl(digestId: string, proof: string): string {
  return `${publicPodcastOrigin()}/api/podcast/audio/${encodeURIComponent(digestId)}/${encodeURIComponent(proof)}`;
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
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname.startsWith("goodbrief-api-")
      || !url.hostname.endsWith(".run.app") || url.username || url.password
      || !FEED_PATH.test(url.pathname)) return null;
    // Deliberately drop all query/forwarding parameters; destination is fixed.
    return publicPodcastFeedUrl(url.pathname.slice("/api/podcast/".length));
  } catch {
    return null; // Misconfiguration still fails closed at the origin gate.
  }
}
