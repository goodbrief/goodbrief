// Extracts the best in-page images from an article URL via Bright Data,
// rehosts them through the image cache, and returns an HTML gallery snippet
// that ArticleView (and ImageLightbox's carousel) can consume.
//
// Tuning lives in feeds.extraction_config:
//   fetch_article_images=true  — enables this flow on each article insert
//   highlights_count: number   — defaults to 5

import { inertDom } from "./inertDom.js";
import type { JSDOM } from "jsdom";
import { fetchTextViaBrightData, type BrightDataCredential } from "./brightdata.js";
import { cacheImageViaBrightData, cacheImageViaDirectFetch } from "./imageCache.js";
import { safeFetch } from "./ssrf.js";
import { escapeHtml } from "./html.js";
import { pruneHiddenNodes } from "./emailHtml.js";
import { htmlToVisibleText } from "./htmlPreview.js";

/** Extract the article body via a CSS selector (when the feed configures one)
 *  or a generic heuristic (article > main > .content > body). jsdom lets us
 *  honor real CSS selectors like '#fAr' or '.a-b' with proper nested-element
 *  containment — the regex approach in articles.ts can't do nested same-tag. */
function extractMainBody(html: string, selector?: string | null): string {
  let dom: JSDOM;
  try {
    dom = new (inertDom())(html);
  } catch {
    return html;
  }
  const doc = dom.window.document;

  // Strip structural/chrome elements and hidden/invisible content before selecting the body.
  doc.querySelectorAll("nav,header,footer,aside,form").forEach((n) => n.remove());
  pruneHiddenNodes(doc, { honorStylesheets: true });

  let target: Element | null = null;
  if (selector) {
    try { target = doc.querySelector(selector); } catch { /* invalid selector */ }
  }
  if (!target) target = doc.querySelector("article, main");
  if (!target) {
    target = doc.querySelector('[class*="article"],[class*="post"],[class*="entry"],[class*="content"],[class*="story"]');
  }
  return (target ? target.outerHTML : doc.body?.innerHTML || html);
}

// Lazy-loading CMSes commonly put a low-quality or data: preview in `src` and
// the actual photograph in one of these data attributes. Choose ONE URL per
// <img>, preferring the final lazy-load attributes. NetCarShow is an exception:
// its visible hero is a signed `-1280-<hash>.jpg` in `src`, while the adjacent
// lazy attribute may be an anti-scraping decoy. Prefer that signed `src` only
// for NetCarShow; imageCache applies an independent byte-level decoy guard.
const IMAGE_ATTRIBUTE_PRIORITY = ["data-original", "data-src", "data-lazy-src", "data-lazy", "src"] as const;
const NETCARSHOW_ATTRIBUTE_PRIORITY = ["src", "data-original", "data-src", "data-lazy-src", "data-lazy"] as const;
const IMG_TAG_RE = /<img\b[^>]*>/gi;
// "badge" deliberately omitted — caught legitimate product photos for
// Rolls-Royce Spectre BLACK BADGE Series II (every gallery image URL contains
// _Black_Badge_) and other "Badge" model variants. Real badge icons are
// already demoted by the score heuristic on size hints.
const CHROME_PATTERNS = /icon|logo|social|pixel|tracking|spacer|sprite|favicon|gtm|gtag|googletag/i;
// Generic thumbnail-naming conventions. Word-boundary delimited so model names
// containing "thumb" / "small" substrings don't false-match.
const THUMB_PATTERNS = /[-_](?:thumb(?:nail)?|tiny|preview)[-_.]/i;

export function isPlausibleImageUrl(url: string): boolean {
  if (!/\.(jpe?g|png|webp|avif|gif)(?:$|\?)/i.test(url)) return false;
  if (CHROME_PATTERNS.test(url)) return false;
  return true;
}

/** Resolve a possibly-relative image URL against the article's origin. */
export function absolutize(url: string, articleUrl: string): string | null {
  try {
    return new URL(url, articleUrl).toString();
  } catch {
    return null;
  }
}

/** Higher score = better candidate. Only generic CMS naming conventions —
 *  source-specific variants (e.g. NetCarShow's `-1280-hash`, `-th-`,
 *  `-wallpaper.`) belong in the per-feed `gallery_selector` instead of
 *  globally tagged here. */
export function imageScore(url: string): number {
  let score = 0;
  // Named "large variant" hints used by most CMSes
  if (/[-_](?:large|hero|original|full|huge|xl|xxl|cover)[-_.]/i.test(url)) score += 10;
  // Width hint embedded in the filename (1280, 1600, 1920, 2048 etc.)
  if (/[-_]\d{4}[-_.]/i.test(url)) score += 5;
  if (THUMB_PATTERNS.test(url)) score -= 5;
  return score;
}

/** Evenly samples N items across an array, preserving original order. For a
 *  30-image gallery and n=5 → indices ~0, 6, 12, 18, 24 (variety across
 *  perspectives), not 0,1,2,3,4 (five near-identical hero-angle shots). */
export function evenlySampleIndices(total: number, n: number): number[] {
  if (total <= n) return Array.from({ length: total }, (_, i) => i);
  const step = total / n;
  return Array.from({ length: n }, (_, i) => Math.floor(i * step));
}

/** NetCarShow now server-renders only the first hero <img>; the remaining
 * gallery is encoded in the same public `thz` array consumed by ncs.ai.js.
 * Reproduce its gFNK public image path so the feed keeps a real gallery
 * instead of being limited to the hero. The downstream byte guard remains the
 * authority: individual signed URLs can still return empty bodies or decoys. */
export function pickNetCarShowGalleryImages(html: string, count: number, baseUrl: string): string[] {
  let host = "";
  try { host = new URL(baseUrl).hostname; } catch { return []; }
  if (!/(^|\.)netcarshow\.com$/i.test(host)) return [];

  const arrayMatch = html.match(/var\s+thz\s*=\s*(\[[\s\S]*?\])\s*;/i);
  const modelMatch = html.match(/var\s+thzMo\s*=\s*['"]([A-Za-z0-9_.-]+)['"]\s*;/i);
  if (!arrayMatch || !modelMatch) return [];

  let encoded: unknown;
  try { encoded = JSON.parse(arrayMatch[1]); } catch { return []; }
  if (!Array.isArray(encoded)) return [];
  const rows = encoded.filter((value): value is string => typeof value === "string" && value.length >= 68 && value !== "hh");
  const chosen = evenlySampleIndices(rows.length, Math.max(0, count)).map((i) => rows[i]);

  return chosen.flatMap((value) => {
    const hash = value.slice(0, 68).split("").filter((_, i) => i % 2 === 0).slice(0, 34).reverse().join("").toLowerCase();
    if (!/^[a-f0-9]{34}$/.test(hash)) return [];

    // The public hash-addressed image works without the browser's gFNT click
    // token. Appending a reconstructed token makes Web Unlocker return a
    // no-KYC/robots error for otherwise accessible images (verified 2026-09-08).
    // Keep the downstream JPEG integrity guard: public URLs can still be decoys.
    return [new URL(`/${modelMatch[1]}-1280-${hash}.jpg`, baseUrl).toString()];
  });
}

/** Returns up to `count` curated image URLs from raw page HTML. Source-order
 *  preserved; for galleries larger than `count` we even-sample to spread the
 *  perspectives, not cluster on the first hero shot. */
export function pickArticleImages(html: string, count: number, baseUrl: string, gallerySelector?: string | null): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  // When the feed configures a gallery selector (e.g. 'img.pvI' for netcarshow's
  // curated preview grid) we scope the IMG hunt to that subtree only. The
  // selector is authoritative: silently falling back to a whole-page scan can
  // admit navigation art, ads, tracking assets, or source anti-scraping decoys.
  // An invalid/empty selector therefore yields no page gallery and lets the
  // adapter fall back to the RSS thumbnail.
  let imgHtml = html;
  if (gallerySelector) {
    try {
      const dom = new (inertDom())(html);
      const matches = Array.from(dom.window.document.querySelectorAll(gallerySelector));
      const scoped = matches.map((el) => (el as HTMLElement).outerHTML).join("\n");
      if (!scoped) return [];
      imgHtml = scoped;
    } catch {
      return [];
    }
  }

  IMG_TAG_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IMG_TAG_RE.exec(imgHtml)) !== null) {
    const tag = m[0];
    let selected: string | null = null;
    const rawSrc = tag.match(/\ssrc\s*=\s*["']([^"']+)["']/i)?.[1];
    const signedNetCarShowSrc = rawSrc
      ? absolutize(rawSrc, baseUrl)
      : null;
    const attributePriority = signedNetCarShowSrc
      && /(^|\.)netcarshow\.com$/i.test(new URL(signedNetCarShowSrc).hostname)
      && /-1280-[a-f0-9]{32,}\.jpe?g(?:$|\?)/i.test(signedNetCarShowSrc)
      ? NETCARSHOW_ATTRIBUTE_PRIORITY
      : IMAGE_ATTRIBUTE_PRIORITY;
    for (const attribute of attributePriority) {
      // Requiring whitespace before the name prevents `src` from matching the
      // tail of `data-src`. HTML emitted by jsdom always quotes these values;
      // the raw-page fallback uses the same conventional form.
      const escaped = attribute.replace(/-/g, "\\-");
      const value = tag.match(new RegExp(`\\s${escaped}\\s*=\\s*["']([^"']+)["']`, "i"))?.[1];
      if (!value) continue;
      const abs = absolutize(value, baseUrl);
      if (!abs || !isPlausibleImageUrl(abs)) continue;
      selected = abs;
      break;
    }
    if (!selected || seen.has(selected)) continue;
    seen.add(selected);
    ordered.push(selected);
  }
  // Score-sort so heros beat thumbs; equal scores keep editorial order via index tiebreak.
  const scored = ordered.map((url, i) => ({ url, i, score: imageScore(url) }));
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  const candidates = scored.map((s) => s.url);
  return evenlySampleIndices(candidates.length, count).map((i) => candidates[i]);
}

/** One curated gallery image, optionally with its caption + credit + orientation
 *  (portrait = taller than wide; drives the recap photo-section layout). */
export interface GalleryItem {
  url: string;
  caption?: string;
  source?: string;
  portrait?: boolean;
}

/** Rokka-gallery picker (SRF-style). The real image isn't in the <img src>
 *  (that's a lazy-load data: placeholder) — it's a Rokka reference on the
 *  figure (`data-image-provider="rokka" data-image-id="…"`) which we resolve
 *  through the feed's `rokka_pattern` (`…/{id}.webp`). We also lift the
 *  `<figcaption>` description + source so captions survive into article.content.
 *  Used only when extraction_config sets a rokka pattern; otherwise the generic
 *  src-scraping `pickArticleImages` path runs. */
export function pickRokkaGalleryItems(
  html: string,
  count: number,
  rokkaPattern: string,
  opts: { figureSelector?: string | null; descSelector?: string | null; sourceSelector?: string | null } = {},
): GalleryItem[] {
  const figSel = opts.figureSelector || "figure.image-figure";
  const descSel = opts.descSelector || ".media-caption__description";
  const srcSel = opts.sourceSelector || ".media-caption__source";
  let figures: Element[];
  try {
    const dom = new (inertDom())(html);
    figures = Array.from(dom.window.document.querySelectorAll(figSel));
  } catch {
    return [];
  }
  const items: GalleryItem[] = [];
  const seen = new Set<string>();
  for (const fig of figures) {
    const idEl = fig.querySelector("[data-image-provider='rokka'][data-image-id]") || fig.querySelector("[data-image-id]");
    const id = idEl?.getAttribute("data-image-id")?.trim();
    if (!id) continue;
    const url = rokkaPattern.replace("{id}", id);
    if (seen.has(url)) continue;
    seen.add(url);
    // Orientation from the figure's declared aspect-ratio (width/height). < 1 = portrait.
    const ar = (idEl?.getAttribute("style") || "").match(/aspect-ratio:\s*([0-9.]+)/i);
    const portrait = ar && Number.isFinite(parseFloat(ar[1])) && parseFloat(ar[1]) < 1 ? true : undefined;
    const caption = (fig.querySelector(descSel)?.textContent || "").replace(/\s+/g, " ").trim() || undefined;
    const source = (fig.querySelector(srcSel)?.textContent || "").replace(/\s+/g, " ").trim() || undefined;
    items.push({ url, caption, source, portrait });
  }
  return evenlySampleIndices(items.length, count).map((i) => items[i]);
}

/** HTML snippet injected at the top of article.content. ImageLightbox's
 *  `extractImages(html)` pass finds these `<img>` tags and builds the carousel
 *  automatically. Items without a caption render as a bare `<img>` (unchanged
 *  NetCarShow behaviour); items WITH a caption render as
 *  `<figure><img alt=caption><figcaption>…</figcaption></figure>` so captions
 *  show inline + the carousel can surface them via the img's alt. */
export function buildGalleryHtml(items: Array<string | GalleryItem>): string {
  const norm = items.map((it) => (typeof it === "string" ? { url: it } : it));
  if (norm.length === 0) return "";
  const html = norm
    .map(({ url, caption, source, portrait }) => {
      const po = portrait ? ' data-portrait="1"' : "";
      if (!caption) return `<img loading="lazy" src="${url}" alt=""${po} />`;
      const cap = escapeHtml(caption);
      const credit = source ? ` <span class="gb-caption-src">${escapeHtml(source)}</span>` : "";
      return `<figure class="gb-figure"><img loading="lazy" src="${url}" alt="${cap}"${po} /><figcaption class="gb-caption">${cap}${credit}</figcaption></figure>`;
    })
    .join("\n");
  return `<div class="article-gallery">${html}</div>`;
}

/** Strip every <img>, <picture>, <figure> from the extracted body — the curated
 *  gallery already sits at the top of article.content; remaining images would
 *  point at blocked CDNs and render as broken. Also strip AdSense blocks and
 *  common ad-container classes that publishers embed inside their article body. */
function stripBodyImages(html: string): string {
  return html
    // Ads — AdSense <ins> blocks + their script siblings + the wrapper divs
    .replace(/<ins\b[^>]*adsbygoogle[\s\S]*?<\/ins>/gi, "")
    .replace(/<div\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:adhMATX|adsbygoogle|googletag|ad-container|sponsored|advertisement)\b[^"']*["'][\s\S]*?<\/div>/gi, "")
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    // Media we can't render
    .replace(/<picture\b[\s\S]*?<\/picture>/gi, "")
    .replace(/<figure\b[\s\S]*?<\/figure>/gi, "")
    .replace(/<img\b[^>]*\/?>/gi, "")
    // Anchors / paragraphs that now wrap nothing
    .replace(/<a\b[^>]*>\s*<\/a>/gi, "")
    .replace(/<p\b[^>]*>\s*<\/p>/gi, "");
}

interface FetchResult {
  /** HTML to write into article.content: gallery + extracted body. */
  contentHtml: string;
  /** Preferred thumbnail URL (already rehosted). */
  thumbnailUrl: string | null;
  /** Whether we extracted enough body text to be worth marking content_source='web'. */
  hasFullBody: boolean;
}

interface FetchOpts {
  /** CSS selector for the article body; null/undefined → heuristic fallback. */
  contentSelector?: string | null;
  /** CSS selector for gallery images; null/undefined → whole-page scan + score. */
  gallerySelector?: string | null;
  /** "direct" → plain SSRF-safe https fetch for the page AND each image (no
   *  Bright Data, no cost). Default "brightdata" preserves existing feeds. */
  imageFetchVia?: "brightdata" | "direct";
  /** Required for every Bright Data page/image request. Resolved from the
   *  feed owner's saved key at the adapter boundary. */
  brightDataCredential?: BrightDataCredential;
  /** When set, resolve gallery images from `<figure>` Rokka refs (`{id}` →
   *  the real image) and capture captions, instead of scraping `<img src>`. */
  rokkaPattern?: string | null;
  /** Caption selectors for the Rokka path (defaults match SRF). */
  captionDescSelector?: string | null;
  captionSourceSelector?: string | null;
}

/** SSRF-safe plain page fetch (no Bright Data) for hosts that don't block our
 *  egress. Mirrors the rss.ts direct branch. */
async function fetchPageDirect(url: string): Promise<string> {
  const res = await safeFetch(url, {
    maxBytes: 10 * 1024 * 1024,
    timeoutMs: 15_000,
    headers: { "User-Agent": "Mozilla/5.0 (compatible; GoodBriefBot/1.0)" },
  });
  if (!res.ok) throw new Error(`direct page fetch failed: HTTP ${res.status}`);
  return res.text();
}

/** End-to-end: one page-fetch + N image rehosts produces a full self-contained
 *  article record. Throws if the page fetch fails; caller falls back. */
export async function fetchAndCacheArticleImages(
  articleUrl: string,
  count = 5,
  opts: FetchOpts = {},
): Promise<FetchResult> {
  const direct = opts.imageFetchVia === "direct";
  if (!direct && !opts.brightDataCredential) {
    throw new Error("Bright Data requires the feed owner's API key");
  }
  const html = direct
    ? await fetchPageDirect(articleUrl)
    : await fetchTextViaBrightData(articleUrl, opts.brightDataCredential!);

  const netCarShowItems = pickNetCarShowGalleryImages(html, count, articleUrl);
  const items: GalleryItem[] = netCarShowItems.length > 0
    ? netCarShowItems.map((url) => ({ url }))
    : opts.rokkaPattern
      ? pickRokkaGalleryItems(html, count, opts.rokkaPattern, {
        figureSelector: opts.gallerySelector,
        descSelector: opts.captionDescSelector,
        sourceSelector: opts.captionSourceSelector,
      })
      : pickArticleImages(html, count, articleUrl, opts.gallerySelector).map((url) => ({ url }));

  // Idempotent: the cacher skips the network call when the object already exists
  // in GCS, so re-runs of the same article cost nothing.
  const cacheImage = direct
    ? cacheImageViaDirectFetch
    : (url: string) => cacheImageViaBrightData(url, opts.brightDataCredential!);
  const rehostPairs = await Promise.all(
    items.map(async (item) => {
      try {
        return { url: await cacheImage(item.url), caption: item.caption, source: item.source } as GalleryItem;
      } catch (e: unknown) {
        console.warn(`gallery rehost failed for ${item.url}: ${(e as Error)?.message || e}`);
        return null;
      }
    }),
  );
  const rehosted: GalleryItem[] = rehostPairs.filter((x): x is GalleryItem => x !== null);

  const gallery = buildGalleryHtml(rehosted);
  const body = stripBodyImages(extractMainBody(html, opts.contentSelector));
  // Heuristic — at least one paragraph of real text. Below this we treat it as
  // image-only and don't claim content_source='web' upstream.
  const bodyText = htmlToVisibleText(body);
  const hasFullBody = bodyText.length > 200;

  const contentHtml = [gallery, hasFullBody ? body : ""].filter(Boolean).join("\n");
  return {
    contentHtml,
    thumbnailUrl: rehosted[0]?.url || null,
    hasFullBody,
  };
}
