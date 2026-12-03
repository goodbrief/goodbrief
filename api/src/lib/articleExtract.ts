/* Readable-article extraction — shared by the on-open /articles/fetch-content
 * route and sync-time content hydration (enabled by default for ordinary RSS;
 * extraction_config.hydrate_content=false is the explicit opt-out).
 * Moved verbatim from routes/articles.ts (2026-07-06) so both paths use the
 * exact same extraction + usability semantics: a page is "usable" only if the
 * extracted main content has >500 chars of text, ≥3 paragraphs, and no paywall
 * indicators — otherwise callers keep the RSS teaser. Opening the article may
 * retry this direct path; AI summary generation is a separate explicit action. */

import { safeFetch } from "./ssrf.js";

export interface ExtractionConfig {
  remove_selectors?: string[];
  remove_tags?: string[];
  content_selector?: string;
  image_providers?: Record<string, { pattern?: string; append?: string }>;
}

const DEFAULT_REMOVE_SELECTORS = [
  "sharing-bar", "modal-flyout", "skiplink", "shimmer",
  "image-gallery__button-container", "image-gallery__counter",
  "utility-bar", "utility-button",
  "share-bar", "social-share", "share-buttons", "sharing-buttons",
  "js-instant-share", "menu-list--share", "share-tools",
  "article-share", "post-share", "social-links",
  "js-modal-main-wrapper",
  "newsletter-signup", "newsletter-promo",
  "related-articles", "recommended-articles",
  "comment-section", "comments-area",
  "h-offscreen",
];
const DEFAULT_REMOVE_TAGS = ["svg", "button", "noscript"];

// Keep this order aligned with articleImages.ts. Publishers commonly put a
// decorative/data-URI placeholder in `src` and rely on their own JavaScript to
// promote one of these attributes. That JavaScript never runs inside the
// GoodBrief reader, so normalize the real URL while we still have the source
// markup rather than rendering the publisher's lazy-load placeholder forever.
const LAZY_IMAGE_ATTRIBUTE_PRIORITY = ["data-original", "data-src", "data-lazy-src", "data-lazy"] as const;

function imageAttribute(tag: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return tag.match(new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1] || null;
}

function resolveHttpImageUrl(raw: string | null, baseOrigin: string): string | null {
  if (!raw) return null;
  const candidate = raw.trim().replace(/&amp;/g, "&");
  // Some publishers put a JSON-encoded responsive-image array in data-src.
  // URL() treats that as a relative path, producing a syntactically valid but
  // useless URL. Only accept values that actually look like one image URL.
  if (!candidate || /^[[{]/.test(candidate) || /^&quot;/.test(candidate)) return null;
  try {
    const resolved = new URL(candidate, baseOrigin);
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved.href : null;
  } catch {
    return null;
  }
}

// These are publisher UI assets carried in otherwise standard lazy-image
// attributes. Promoting them would surface comment prompts, print buttons, or
// generic subscription placeholders inside the reader as if they were article
// illustrations.
const NON_ARTICLE_LAZY_IMAGE_PATTERNS = [
  /\/bg_comment\.svg(?:$|[?#])/i,
  /cdn\.printfriendly\.com\/buttons\//i,
  /businessinsider\.com\/public\/assets\/logos\/placeholder\.png(?:$|[?#])/i,
];

function isArticleLazyImage(url: string): boolean {
  return !NON_ARTICLE_LAZY_IMAGE_PATTERNS.some((pattern) => pattern.test(url));
}

function normalizeLazyLoadedImages(html: string, baseOrigin: string): string {
  return html.replace(/<img\b[^>]*>/gi, (tag) => {
    const preferred = LAZY_IMAGE_ATTRIBUTE_PRIORITY
      .map((name) => resolveHttpImageUrl(imageAttribute(tag, name), baseOrigin))
      .find((url): url is string => !!url && isArticleLazyImage(url));
    const lazySrcset = imageAttribute(tag, "data-srcset");
    const srcsetFallback = resolveHttpImageUrl(
      lazySrcset?.split(",")[0]?.trim().split(/\s+/)[0] || null,
      baseOrigin,
    );
    const src = preferred
      || (srcsetFallback && isArticleLazyImage(srcsetFallback) ? srcsetFallback : null)
      || resolveHttpImageUrl(imageAttribute(tag, "src"), baseOrigin);
    if (!src) return tag;

    let normalized = tag.replace(/\s(?:data-original|data-src|data-lazy-src|data-lazy|data-srcset|data-sizes)\s*=\s*["'][^"']*["']/gi, "");
    if (/\ssrc\s*=\s*["'][^"']*["']/i.test(normalized)) {
      normalized = normalized.replace(/(\ssrc\s*=\s*)["'][^"']*["']/i, `$1"${src}"`);
    } else {
      normalized = normalized.replace(/^<img\b/i, `<img src="${src}"`);
    }
    return normalized;
  });
}

function applyExtractionConfig(html: string, config: ExtractionConfig): string {
  let clean = html;

  // Startupticker and similar publisher templates wrap supporter/sponsor logos
  // in these anchors inside the extracted article body. Removing the complete
  // anchor before lazy-image promotion avoids turning dormant footer chrome
  // into a large inline logo gallery.
  clean = clean.replace(/<a\b(?=[^>]*\bclass=["'][^"']*\blink-partner\b[^"']*["'])[^>]*>[\s\S]*?<\/a>/gi, "");

  const tagsToRemove = config.remove_tags?.length ? config.remove_tags : DEFAULT_REMOVE_TAGS;
  for (const tag of tagsToRemove) {
    // Escape — remove_tags is owner-writable via extraction_config; an
    // unescaped value could compile a catastrophic-backtracking regex
    // (self-DoS of one fetch). Matches the remove_selectors path below.
    const t = String(tag).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    clean = clean.replace(new RegExp(`<${t}[\\s\\S]*?<\\/${t}>`, "gi"), "");
    clean = clean.replace(new RegExp(`<${t}[^>]*\\/?>`, "gi"), "");
  }

  const selectorsToRemove = config.remove_selectors?.length ? config.remove_selectors : DEFAULT_REMOVE_SELECTORS;
  for (const sel of selectorsToRemove) {
    const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`<[a-z][a-z0-9]*[^>]*class="[^"]*${escaped}[^"]*"[^>]*>[\\s\\S]*?(?:<\\/[a-z][a-z0-9]*>\\s*){1,30}`, "gi");
    clean = clean.replace(re, "");
  }

  clean = clean.replace(/<[a-z][a-z0-9]*[^>]*data-share-url="[^"]*"[^>]*>[\s\S]*?<\/[a-z][a-z0-9]*>/gi, "");
  clean = clean.replace(/<[a-z][a-z0-9]*[^>]*data-event-track="[^"]*share[^"]*"[^>]*>[\s\S]*?<\/[a-z][a-z0-9]*>/gi, "");
  clean = clean.replace(/<span[^>]*class="[^"]*h-offscreen[^"]*"[^>]*>[^<]*(?:teilen|share)[^<]*<\/span>/gi, "");
  clean = clean.replace(/<span[^>]*aria-hidden="true"[^>]*>\s*(?:Facebook|Bluesky|LinkedIn|WhatsApp|X|Twitter|E-Mail|Link kopieren)\s*<\/span>/gi, "");
  clean = clean.replace(/<li[^>]*class="[^"]*menu-list__item[^"]*"[^>]*>[\s\S]*?<\/li>/gi, "");

  if (config.image_providers?.rokka) {
    const p = config.image_providers.rokka;
    clean = clean.replace(
      /data-image-provider="rokka"\s+data-image-id="([^"]+)"[^>]*>[\s\S]*?<img[^>]*src=["']data:image[^"']*["'][^>]*>/gi,
      (match, imageId) => {
        const altMatch = match.match(/alt=["']([^"']*)["']/i);
        const alt = altMatch ? altMatch[1] : "";
        const imgUrl = (p.pattern || "").replace("{id}", imageId);
        return `><img src="${imgUrl}" alt="${alt}" loading="lazy" style="max-width:100%;height:auto;">`;
      },
    );
  }
  if (config.image_providers?.il) {
    const p = config.image_providers.il;
    clean = clean.replace(
      /data-image-provider="il"\s+data-image-id="([^"]+)"[^>]*>[\s\S]*?<img[^>]*src=["']data:image[^"']*["'][^>]*>/gi,
      (match, imageUrl) => {
        const altMatch = match.match(/alt=["']([^"']*)["']/i);
        const alt = altMatch ? altMatch[1] : "";
        const decodedUrl = imageUrl.replace(/&amp;/g, "&");
        return `><img src="${decodedUrl}${p.append || ""}" alt="${alt}" loading="lazy" style="max-width:100%;height:auto;">`;
      },
    );
  }

  return clean;
}

/** Balanced extraction of the first element whose class contains `cls`.
 *  Regex alone can't handle nested same-tag closes (a lazy match stops at the
 *  FIRST closing tag), so count open/close tags of the matched element's tag
 *  to find its real end. Used for class-based content_selector (".wysiwyg"). */
function extractByClass(html: string, cls: string): string | null {
  const esc = cls.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const open = html.match(new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*class="[^"]*${esc}[^"]*"[^>]*>`, "i"));
  if (!open || open.index === undefined) return null;
  const tag = open[1].toLowerCase();
  const re = new RegExp(`<(/?)${tag}\\b`, "gi");
  re.lastIndex = open.index;
  let depth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    depth += m[1] === "/" ? -1 : 1;
    if (depth === 0) {
      const closeEnd = html.indexOf(">", m.index);
      return html.slice(open.index, closeEnd === -1 ? html.length : closeEnd + 1);
    }
  }
  return html.slice(open.index); // unbalanced markup — take the rest
}

export function extractMainContent(html: string, baseOrigin: string, config: ExtractionConfig = {}): string {
  let clean = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<header[\s\S]*?<\/header>/gi, "")
    .replace(/<footer[\s\S]*?<\/footer>/gi, "")
    .replace(/<aside[\s\S]*?<\/aside>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");

  const contentSelector = config.content_selector;
  let found = false;

  if (contentSelector) {
    // Comma-separated list: extract each selector's FIRST match and concatenate
    // in order — e.g. ".imageContainer,.wysiwyg" (deutsche-startups: the featured
    // image lives in its own container before the article body). ".x" selects by
    // class with balanced extraction; a plain value is a tag selector.
    const segs: string[] = [];
    for (const part of String(contentSelector).split(",").map((s) => s.trim()).filter(Boolean)) {
      if (part.startsWith(".")) {
        const seg = extractByClass(clean, part.slice(1));
        if (seg) segs.push(seg);
      } else {
        const cs = part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const m = clean.match(new RegExp(`<${cs}[\\s\\S]*?>([\\s\\S]*)<\\/${cs}>`, "i"));
        if (m) segs.push(m[0]);
      }
    }
    if (segs.length) { clean = segs.join("\n"); found = true; }
  }

  if (!found) {
    const articleMatch = clean.match(/<article[\s\S]*?>([\s\S]*)<\/article>/i);
    if (articleMatch) clean = articleMatch[0];
    else {
      const mainMatch = clean.match(/<main[\s\S]*?>([\s\S]*)<\/main>/i);
      if (mainMatch) clean = mainMatch[0];
      else {
        // Class-based div candidates: the lazy [\s\S]*?<\/div> stops at the
        // FIRST closing div, so a nested layout yields a tiny fragment (e.g.
        // deutsche-startups' <div class="postHead"> → 535 chars → bogus AI
        // fallback). Only accept a candidate that actually carries substantial
        // text; otherwise fall through to <body> (nav/header/footer/aside are
        // already stripped above).
        let picked: string | null = null;
        for (const m of clean.matchAll(/<div[^>]*class="[^"]*(?:article|post|entry|content|story)[^"]*"[^>]*>[\s\S]*?<\/div>/gi)) {
          if (htmlToText(m[0]).length > 500) { picked = m[0]; break; }
        }
        if (picked) clean = picked;
        else {
          const bodyMatch = clean.match(/<body[^>]*>([\s\S]*)<\/body>/i);
          if (bodyMatch) clean = bodyMatch[1];
        }
      }
    }
  }

  clean = applyExtractionConfig(clean, config);

  clean = clean
    .replace(/<div[^>]*style="display:none[^"]*"[^>]*>[\s\S]*?<\/div>/gi, "")
    .replace(/<hr[^>]*>/gi, "")
    .replace(/<meta[^>]*>/gi, "")
    .replace(/<link[^>]*>/gi, "");

  clean = clean.replace(/<picture[^>]*>([\s\S]*?)<\/picture>/gi, (_match, inner) => {
    const srcsetMatch = inner.match(/srcset=["']([^"']+)["']/i);
    const altMatch = inner.match(/alt=["']([^"']*)["']/i);
    const srcMatch = inner.match(/src=["'](https?:\/\/[^"']+)["']/i);
    if (srcsetMatch) {
      let imgUrl = srcsetMatch[1].split(",")[0].trim().split(/\s+/)[0];
      if (imgUrl.startsWith("/")) imgUrl = baseOrigin + imgUrl;
      const alt = altMatch ? altMatch[1] : "";
      return `<img src="${imgUrl}" alt="${alt}" loading="lazy" style="max-width:100%;height:auto;">`;
    }
    if (srcMatch) {
      const alt = altMatch ? altMatch[1] : "";
      return `<img src="${srcMatch[1]}" alt="${alt}" loading="lazy" style="max-width:100%;height:auto;">`;
    }
    return _match;
  });

  clean = normalizeLazyLoadedImages(clean, baseOrigin);

  clean = clean.replace(/(<img[^>]+src=["'])(\/[^"']+)(["'])/gi, `$1${baseOrigin}$2$3`);
  clean = clean.replace(/(srcset=["'])(\/[^"']+)(["'])/gi, `$1${baseOrigin}$2$3`);

  return clean;
}

// Textual indicators are strong signals; the CSS ones (blur/hidden utility
// classes) exist on countless Tailwind sites decoratively — a16z articles
// carry pointer-events-none + invisible with 23k chars of real text. CSS-only
// combos therefore count ONLY when the visible text is short, which is what a
// genuinely blurred teaser looks like (fixed 2026-07-09; the old ≥2-of-any
// rule false-positived ~300 a16z/sifted articles in the content backfill).
const PAYWALL_TEXT = [
  "paywall", "subscribe to read", "sign up to continue", "members only",
  "premium content", "login to read",
];
const PAYWALL_CSS = ["pointer-events-none", "invisible", "blur("];

export function isPaywalled(html: string): boolean {
  const lower = html.toLowerCase();
  const textual = PAYWALL_TEXT.filter((p) => lower.includes(p)).length;
  if (textual >= 2) return true;
  const css = PAYWALL_CSS.filter((p) => lower.includes(p)).length;
  if (textual >= 1 && css >= 1) return true;
  if (css >= 2) return htmlToText(html).length < 2000;
  return false;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface ReadableArticle {
  /** Extracted main-content HTML ("" when the fetch itself failed). */
  extractedHtml: string;
  /** The page's <title> (decoded, trimmed) — lets bookmark-add replace its
   *  synthesized "host — slug" placeholder with the real headline. */
  pageTitle?: string;
  /** True when the extraction passed the usability gate (enough text, real
   *  paragraphs, no paywall) — only then should callers store it as the
   *  article's full content. */
  usable: boolean;
}

/** Extraction + usability gate on ALREADY-FETCHED html (no network). Used by
 *  fetchReadableArticle and by the backfill ingest mode, where a local driver
 *  on a residential IP fetches pages whose hosts block our datacenter egress
 *  (TechCrunch) and posts the raw HTML for the same gate + storage. */
export function evaluateReadable(html: string, url: string, config: ExtractionConfig = {}): ReadableArticle {
  let baseOrigin = "";
  try { baseOrigin = new URL(url).origin; } catch { /* keep "" */ }
  const extracted = extractMainContent(html, baseOrigin, config);
  const text = htmlToText(extracted);
  const hasParagraphs = (extracted.match(/<p[\s>]/gi) || []).length >= 3;
  // Two ways to qualify: classic paragraph markup, OR plenty of sentence-like
  // text. The <p>-count alone false-negatives articles built from quote/list
  // markup (SRF "Reaktionen" pieces: 17k chars of text, 3 <p> tags → bogus AI
  // fallback). Sentence density keeps nav/link-soup out (many chars, few
  // sentence terminators).
  const sentences = (text.match(/[.!?»«"]\s/g) || []).length;
  const substantial = (text.length > 500 && hasParagraphs) || (text.length > 2000 && sentences >= 12);
  const titleMatch = html.match(/<title[^>]*>([\s\S]{0,600}?)<\/title>/i);
  const pageTitle = titleMatch ? htmlToText(titleMatch[1]).trim().slice(0, 300) || undefined : undefined;
  return { extractedHtml: extracted, pageTitle, usable: substantial && !isPaywalled(extracted) };
}

/** Fetch a URL directly (SSRF-guarded) and extract its readable main content.
 *  Never throws — a failed fetch returns { extractedHtml: "", usable: false }. */
export async function fetchReadableArticle(url: string, config: ExtractionConfig = {}): Promise<ReadableArticle> {
  try {
    const pageRes = await safeFetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9,de;q=0.8",
      },
      timeoutMs: 15_000,
      maxBytes: 10 * 1024 * 1024,
    });
    if (!pageRes.ok) return { extractedHtml: "", usable: false };

    const html = await pageRes.text();
    return evaluateReadable(html, url, config);
  } catch (err: unknown) {
    console.log(`fetchReadableArticle failed for ${url}: ${(err as Error)?.message || err}`);
    return { extractedHtml: "", usable: false };
  }
}
