import { decodeEntities, safeDate, stripCdata, stripHtml, extractExcerpt } from "./xml.js";
import { safeExternalUrl } from "./html.js";

export interface PodcastEpisode {
  guid: string;
  title: string;
  description: string;
  excerpt: string;
  pageUrl: string;
  audioUrl: string;
  audioMimeType: string | null;
  audioFileSize: number | null;
  durationSeconds: number | null;
  publishedAt: string;
  imageUrl: string | null;
  author: string | null;
}

export interface PodcastFeedDocument {
  title: string;
  description: string;
  author: string | null;
  siteUrl: string | null;
  imageUrl: string | null;
  language: string | null;
  episodes: PodcastEpisode[];
}

function tag(block: string, name: string): string {
  const escaped = name.replace(":", "\\:");
  return stripCdata(block.match(new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)<\\/${escaped}>`, "i"))?.[1] || "");
}

function attr(block: string, tagName: string, attrName: string): string {
  const escaped = tagName.replace(":", "\\:");
  const m = block.match(new RegExp(`<${escaped}\\b[^>]*\\b${attrName}=["']([^"']+)["'][^>]*>`, "i"));
  return decodeEntities(m?.[1] || "").trim();
}

export function parsePodcastDuration(value?: string | null): number | null {
  if (!value) return null;
  const clean = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(clean)) return Number(clean);
  const parts = clean.split(":").map(Number);
  if (!parts.length || parts.some((part) => !Number.isFinite(part))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

export function parsePodcastFeed(xml: string): PodcastFeedDocument {
  const channel = xml.match(/<channel[\s>]([\s\S]*?)<\/channel>/i)?.[1] || xml;
  const firstItem = channel.search(/<item[\s>]/i);
  const header = firstItem >= 0 ? channel.slice(0, firstItem) : channel;
  const title = stripHtml(tag(header, "title")) || "Untitled podcast";
  const description = stripHtml(tag(header, "description") || tag(header, "itunes:summary"));
  const author = stripHtml(tag(header, "itunes:author") || tag(header, "managingEditor")) || null;
  const siteUrl = safeExternalUrl(decodeEntities(tag(header, "link")).trim());
  const imageUrl = safeExternalUrl(attr(header, "itunes:image", "href") || attr(header, "image", "href") || tag(tag(header, "image"), "url") || "");
  const language = stripHtml(tag(header, "language")) || null;

  const episodes: PodcastEpisode[] = [];
  const itemRegex = /<item[\s>]([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(channel)) !== null) {
    const item = match[1];
    const enclosure = item.match(/<enclosure\b([^>]*)>/i)?.[1] || "";
    const audioUrl = safeExternalUrl(decodeEntities(enclosure.match(/\burl=["']([^"']+)["']/i)?.[1] || "").trim()) || "";
    const audioMimeType = enclosure.match(/\btype=["']([^"']+)["']/i)?.[1] || null;
    if (!audioUrl || (audioMimeType && !/^audio\//i.test(audioMimeType) && !/\.m(?:p3|4a)(?:[?#]|$)|\.wav(?:[?#]|$)/i.test(audioUrl))) continue;
    const sizeRaw = enclosure.match(/\blength=["'](\d+)["']/i)?.[1];
    const descriptionHtml = tag(item, "content:encoded") || tag(item, "description") || tag(item, "itunes:summary");
    const pageUrl = safeExternalUrl(decodeEntities(tag(item, "link")).trim()) || audioUrl;
    const guid = stripHtml(tag(item, "guid")) || audioUrl;
    const itemImage = safeExternalUrl(attr(item, "itunes:image", "href")) || imageUrl;
    episodes.push({
      guid,
      title: stripHtml(tag(item, "title")) || "Untitled episode",
      description: descriptionHtml,
      excerpt: extractExcerpt(descriptionHtml, 360),
      pageUrl,
      audioUrl,
      audioMimeType,
      audioFileSize: sizeRaw ? Number(sizeRaw) : null,
      durationSeconds: parsePodcastDuration(tag(item, "itunes:duration")),
      publishedAt: safeDate(tag(item, "pubDate") || tag(item, "dc:date")),
      imageUrl: itemImage,
      author: stripHtml(tag(item, "itunes:author")) || author,
    });
  }

  episodes.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime());
  return { title, description, author, siteUrl, imageUrl, language, episodes };
}

/** Numeric Apple collection ID from a standard Apple Podcasts URL or a bare ID. */
export function extractApplePodcastId(input: string): string | null {
  return input.trim().match(/(?:podcasts\.apple\.com\/[^/]+\/podcast\/[^/]+\/id|^)(\d{5,})(?:[?/#]|$)/i)?.[1] || null;
}

/** Resolve an Apple Podcasts URL/id, direct RSS URL, or podcast webpage to a canonical RSS URL. */
export async function resolvePodcastRssUrl(input: string, fetchSafe: (url: string) => Promise<Response>): Promise<string> {
  const value = input.trim();
  const appleId = extractApplePodcastId(value);
  if (appleId) {
    const lookup = await fetch(`https://itunes.apple.com/lookup?id=${encodeURIComponent(appleId)}&entity=podcast`, {
      headers: { "User-Agent": "GoodBrief/1.0" },
    });
    if (!lookup.ok) throw new Error(`Apple Podcasts lookup returned ${lookup.status}`);
    const data = await lookup.json();
    const feedUrl = data?.results?.find((row) => row.feedUrl)?.feedUrl;
    if (!feedUrl) throw new Error("Apple Podcasts listing has no RSS feed URL");
    return feedUrl;
  }

  let url = value;
  if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
  const response = await fetchSafe(url);
  if (!response.ok) throw new Error(`URL returned ${response.status}`);
  const body = await response.text();
  if (/<(?:rss|feed)[\s>]/i.test(body) && /<enclosure\b[^>]*\btype=["']audio\//i.test(body)) return url;
  const alternate = body.match(/<link\b[^>]*type=["']application\/(?:rss|atom)\+xml["'][^>]*href=["']([^"']+)["']/i)
    || body.match(/<link\b[^>]*href=["']([^"']+)["'][^>]*type=["']application\/(?:rss|atom)\+xml["']/i);
  if (!alternate?.[1]) throw new Error("No podcast RSS feed was found at this URL");
  return new URL(decodeEntities(alternate[1]), url).toString();
}
