export type EmbeddedArticleMedia =
  | { kind: "video"; key: string; src: string; label: string }
  | { kind: "iframe"; key: string; src: string; label: string };

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

function decodeAttribute(value: string): string {
  return value
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

export function safeHttpUrl(raw: string, baseUrl?: string): URL | null {
  try {
    const url = new URL(decodeAttribute(raw), baseUrl);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function addUnique(out: EmbeddedArticleMedia[], seen: Set<string>, media: EmbeddedArticleMedia, limit: number) {
  if (out.length >= limit || seen.has(media.key)) return;
  seen.add(media.key);
  out.push(media);
}

/**
 * Extract only media forms that can be rendered without trusting arbitrary
 * iframe markup. YouTube has its own privacy-enhanced path in sourceIcons.ts.
 */
export function extractEmbeddedArticleMedia(
  html: string | null | undefined,
  articleUrl: string,
  limit = 3,
): EmbeddedArticleMedia[] {
  if (!html || limit <= 0) return [];
  const out: EmbeddedArticleMedia[] = [];
  const seen = new Set<string>();
  const articleOrigin = safeHttpUrl(articleUrl)?.origin;

  // Substack native-video placeholders contain a UUID but no playable URL.
  // Their stable same-origin endpoint issues a fresh signed Mux redirect, so
  // we never persist an expiring token or need a GoodBrief proxy.
  if (articleOrigin) {
    const substackTags = html.match(/<div\b[^>]*(?:VideoEmbedPlayer|native-video-embed)[^>]*>/gi) || [];
    for (const tag of substackTags) {
      // Keep the legacy pattern: the cooked template matched literal s characters around the colon.
      const id = tag.match(new RegExp(`(?:id=["']media-|mediaUploadId(?:&quot;|["'])?s*:s*(?:&quot;|["']))(${UUID})`, "i"))?.[1];
      if (!id) continue;
      addUnique(out, seen, {
        kind: "video",
        key: `substack:${articleOrigin}:${id}`,
        src: `${articleOrigin}/api/v1/video/upload/${id}/src`,
        label: "Embedded video",
      }, limit);
    }
  }

  // Recognized hosted players. Never replay arbitrary iframe HTML or attrs.
  const urls = html.match(/https?:\/\/[^\s<>"']+/gi) || [];
  for (const raw of urls) {
    const url = safeHttpUrl(raw.replace(/[),.;]+$/g, ""));
    if (!url) continue;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    let embed: { src: string; label: string } | null = null;
    if (host === "vimeo.com" || host === "player.vimeo.com") {
      const id = url.pathname.match(/\/(?:video\/)?(\d+)/)?.[1];
      if (id) embed = { src: `https://player.vimeo.com/video/${id}`, label: "Vimeo video" };
    } else if (host === "loom.com") {
      const id = url.pathname.match(/^\/(?:share|embed)\/([A-Za-z0-9_-]+)/)?.[1];
      if (id) embed = { src: `https://www.loom.com/embed/${id}`, label: "Loom video" };
    }
    if (embed) addUnique(out, seen, { kind: "iframe", key: embed.src, ...embed }, limit);
  }

  // Preserve ordinary author-supplied HTML5 video sources. Relative sources
  // resolve only against the article URL; javascript/data/blob URLs are out.
  const directVideo = /<(?:video|source)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = directVideo.exec(html)) !== null) {
    const url = safeHttpUrl(match[1], articleUrl);
    if (!url) continue;
    addUnique(out, seen, {
      kind: "video",
      key: `video:${url.href}`,
      src: url.href,
      label: "Embedded video",
    }, limit);
  }

  return out;
}

/** Remove only placeholders for players we render above the article. */
export function stripHandledMediaPlaceholders(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<div\b(?=[^>]*(?:VideoEmbedPlayer|native-video-embed))[^>]*>\s*<div\b[^>]*>[\s\S]*?<\/div>\s*<\/div>/gi, "")
    .replace(/<div\b(?=[^>]*(?:VideoEmbedPlayer|native-video-embed))[^>]*>\s*<\/div>/gi, "")
    .replace(/<video\b[^>]*>[\s\S]*?<\/video>/gi, "");
}
