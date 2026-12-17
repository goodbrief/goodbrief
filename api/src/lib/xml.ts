/** Shared XML/RSS/Atom parsing utilities — ported from fetch-feed and preview-feed. */
import { htmlPreview, htmlToVisibleText } from "./htmlPreview.js";
import { safeExternalUrl } from "./html.js";

export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function stripHtml(html: string): string {
  return htmlToVisibleText(html || "");
}

export function extractExcerpt(html: string, maxLen = 200): string {
  return htmlPreview(html, maxLen, true);
}

/** HTML → visible plain text for AI prompts: keeps safe link/image URLs as LINK:/IMG: markers, drops hidden content and invisible Unicode. */
export function htmlToTextForAI(html: string): string {
  return htmlToVisibleText(html || "", {
    preserveBreaks: true,
    links: "marker",
    images: "marker",
  });
}

/**
 * Convert article/newsletter HTML into the visible plain text we feed to the recap LLM:
 * drops hidden elements, non-content tags, comments and invisible Unicode, turns visible images
 * into `[image: <alt> — <src>]`, preserves paragraph breaks, and caps length.
 */
export function htmlToRecapText(html: string, maxLen = 8000, options: { preserveLinks?: boolean } = {}): string {
  return htmlToVisibleText(html || "", {
    preserveBreaks: true,
    images: "recap",
    links: options.preserveLinks ? "inline" : "none",
    maxLen,
  });
}

export function extractImageFromHtml(html: string): string | null {
  const decoded = decodeEntities(html);
  const match = decoded.match(/<img[^>]+src=["']([^"']+)["']/i);
  return safeExternalUrl(match?.[1]?.trim() || "");
}

export function parseArticleDate(dateStr?: string | null) {
  let cleaned = typeof dateStr === "string" ? dateStr.trim() : "";
  cleaned = cleaned.replace(
    /^(\w{3},\s+\d{1,2}\s+\w{3}\s+)(\d{2})(\s+\d{2}:\d{2})/,
    (_m, prefix, yy, rest) => `${prefix}20${yy}${rest}`,
  );
  cleaned = cleaned.replace(
    /(\d{4}-\d{2}-\d{2})[A-Z]{2,5}(\d{2}:\d{2})/,
    "$1T$2",
  );
  cleaned = cleaned
    .replace(
      /\b(CET|CEST|EST|EDT|PST|PDT|GMT|UTC|MEZ|MESZ|ET|PT|CT|MT)\b/g,
      "",
    )
    .trim();
  const timestamp = Date.parse(cleaned);
  const hasFeedDate = Number.isFinite(timestamp);
  const now = Date.now();
  return {
    published_at: new Date(hasFeedDate ? Math.min(timestamp, now) : now).toISOString(),
    hasFeedDate,
  };
}

export function safeDate(dateStr?: string | null): string {
  return parseArticleDate(dateStr).published_at;
}

export function stripCdata(text: string): string {
  let result = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  result = result.replace(/<!--\[CDATA\[([\s\S]*?)\]\]-->/g, "$1");
  return result.trim();
}

export interface ParsedArticle {
  title: string;
  excerpt: string;
  content: string;
  url: string;
  image_url: string | null;
  published_at: string;
  hasFeedDate: boolean;
}

export function parseRSSorAtom(xmlText: string): ParsedArticle[] {
  const articles: ParsedArticle[] = [];

  const itemRegex = /<item[\s>]([\s\S]*?)<\/item>/gi;
  let match;

  while ((match = itemRegex.exec(xmlText)) !== null) {
    const item = match[1];
    const title = stripCdata(
      item.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "Untitled",
    );
    const rawLink =
      stripCdata(item.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] || "") ||
      item.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ||
      "";
    const trimmedLink = decodeEntities(rawLink).trim();
    const link = trimmedLink ? safeExternalUrl(trimmedLink) : "";
    if (link === null) continue;
    const descRaw =
      item.match(/<description[^>]*>([\s\S]*?)<\/description>/i)?.[1] || "";
    const desc = stripCdata(descRaw);
    const contentEncodedRaw =
      item.match(
        /<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/i,
      )?.[1] || "";
    const contentEncoded = stripCdata(contentEncodedRaw);
    const pubDate =
      item.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1]?.trim() ||
      item.match(/<dc:date[^>]*>([\s\S]*?)<\/dc:date>/i)?.[1]?.trim();

    const content = contentEncoded || desc;
    const decodedContent = decodeEntities(content);
    const imageMatch = decodedContent.match(/<img[^>]+src=["']([^"']+)["']/i);
    const descImage = extractImageFromHtml(desc);
    const enclosureMatch = item.match(
      /<enclosure[^>]+url=["']([^"']+)["'][^>]+type=["']image/i,
    );
    const mediaMatch = item.match(
      /<media:content[^>]+url=["']([^"']+)["']/i,
    );

    articles.push({
      title: stripHtml(title),
      excerpt: extractExcerpt(desc || contentEncoded),
      content,
      url: link,
      image_url: safeExternalUrl(decodeEntities(
        mediaMatch?.[1] ||
        enclosureMatch?.[1] ||
        imageMatch?.[1] ||
        descImage ||
        "",
      ).trim()),
      ...parseArticleDate(pubDate),
    });
  }

  if (articles.length === 0) {
    const entryRegex = /<entry[\s>]([\s\S]*?)<\/entry>/gi;
    while ((match = entryRegex.exec(xmlText)) !== null) {
      const entry = match[1];
      const title = stripCdata(
        entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "Untitled",
      );
      const rawLink =
        entry.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] || "";
      const trimmedLink = decodeEntities(rawLink).trim();
      const link = trimmedLink ? safeExternalUrl(trimmedLink) : "";
      if (link === null) continue;
      const summaryRaw =
        entry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] || "";
      const summary = stripCdata(summaryRaw);
      const contentRaw =
        entry.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || "";
      const content = stripCdata(contentRaw) || summary;
      const published =
        entry
          .match(/<published[^>]*>([\s\S]*?)<\/published>/i)?.[1]
          ?.trim() ||
        entry.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i)?.[1]?.trim();
      const imgTag = entry.match(/<img[^>]*>([^<]+)/i)?.[1]?.trim();
      const imgFromContent = content.match(
        /<img[^>]+src=["']([^"']+)["']/i,
      )?.[1];

      articles.push({
        title: stripHtml(title),
        excerpt: extractExcerpt(summary || content),
        content,
        url: link,
        image_url: safeExternalUrl(decodeEntities(imgFromContent || imgTag || "").trim()),
        ...parseArticleDate(published),
      });
    }
  }

  return articles;
}
