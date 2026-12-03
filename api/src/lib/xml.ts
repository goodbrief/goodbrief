/** Shared XML/RSS/Atom parsing utilities — ported from fetch-feed and preview-feed. */
import { htmlPreview } from "./htmlPreview.js";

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
  return decodeEntities(html).replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

export function extractExcerpt(html: string, maxLen = 200): string {
  return htmlPreview(html, maxLen, true);
}

/** HTML → plain text for AI prompts: keeps link/image URLs as LINK:/IMG: markers, decodes entities. */
export function htmlToTextForAI(html: string): string {
  return html
    .replace(/<a[^>]+href=["']([^"']{10,})["'][^>]*>/gi, " LINK:$1 ")
    .replace(/<img[^>]+src=["']([^"']{10,})["'][^>]*>/gi, " IMG:$1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#[0-9]+;/g, "").replace(/&[a-z]+;/g, " ")
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s{3,}/g, "\n\n")
    .trim();
}

/**
 * Convert article/newsletter HTML into the plain text we feed to the recap LLM:
 * drops styling/scripts, keeps the actual text, turns images into `[image: <alt> — <src>]`
 * so the model gets image context + URLs (the recap is a text-only call), and caps length.
 */
export function htmlToRecapText(html: string, maxLen = 8000): string {
  if (!html) return "";
  let s = html
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<img[^>]*(?:width|height)\s*=\s*["']?1["']?[^>]*>/gi, "")
    .replace(/<img\b[^>]*>/gi, (m) => {
      const alt = (m.match(/\balt=["']([^"']*)["']/i) || [])[1] || "";
      const src = (m.match(/\bsrc=["']([^"']+)["']/i) || [])[1] || "";
      if (!alt && !src) return " ";
      return ` [image${alt ? ": " + alt : ""}${src ? " — " + src : ""}] `;
    })
    .replace(/<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  s = decodeEntities(s)
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return s.length > maxLen ? s.slice(0, maxLen) + "…" : s;
}

export function extractImageFromHtml(html: string): string | null {
  const decoded = decodeEntities(html);
  const match = decoded.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match?.[1] || null;
}

export function safeDate(dateStr?: string | null): string {
  if (!dateStr) return new Date().toISOString();
  try {
    let cleaned = dateStr.trim();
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
    const d = new Date(cleaned);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  } catch {
    return new Date().toISOString();
  }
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
    const link =
      item.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]?.trim() ||
      item.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ||
      "";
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
      image_url:
        mediaMatch?.[1] ||
        enclosureMatch?.[1] ||
        imageMatch?.[1] ||
        descImage ||
        null,
      published_at: safeDate(pubDate),
    });
  }

  if (articles.length === 0) {
    const entryRegex = /<entry[\s>]([\s\S]*?)<\/entry>/gi;
    while ((match = entryRegex.exec(xmlText)) !== null) {
      const entry = match[1];
      const title = stripCdata(
        entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "Untitled",
      );
      const link =
        entry.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] || "";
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
        image_url: imgFromContent || imgTag || null,
        published_at: safeDate(published),
      });
    }
  }

  return articles;
}
