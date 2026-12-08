import type { ArticleRow } from "@/types/apiRows";
import { Modal } from "@/components/ui/modal";
import { useEffect, useCallback, useState, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { X, ChevronLeft, ChevronRight, Loader2, ImageOff } from "lucide-react";
import { http } from "@/lib/http";
import { safeHttpUrl } from "@/lib/embeddedMedia";
import { isAppCachedImageUrl } from "@/lib/markdownUtils";

function safeImageUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (isAppCachedImageUrl(trimmed)) return trimmed;
  return safeHttpUrl(trimmed.startsWith("//") ? `https:${trimmed}` : trimmed)?.href ?? null;
}

interface ImageLightboxProps {
  previewImage: string;
  articleId: string;   // DB article id — used to load cached content first
  articleUrl: string;  // fallback for fresh fetch
  cachedContent?: string; // already-fetched content — only used if contentSource === 'web'
  contentSource?: string; // 'web' = full fetch, 'feed' = RSS excerpt (may lack images), 'ai' = no images
  onClose: () => void;
}

function extractImages(html: string, baseOrigin = ""): string[] {
  const urls: string[] = [];

  // Match all <img> tags and grab src + srcset
  const imgRe = /<img([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = imgRe.exec(html)) !== null) {
    const attrs = m[1];

    // Prefer the highest-res srcset candidate
    const srcsetMatch = attrs.match(/srcset=["']([^"']+)["']/i);
    if (srcsetMatch) {
      // Pick the last (usually largest) srcset candidate
      const candidates = srcsetMatch[1]
        .split(",")
        .map(s => s.trim().split(/\s+/)[0])
        .filter(Boolean);
      if (candidates.length > 0) {
        urls.push(candidates[candidates.length - 1]);
        continue;
      }
    }

    // Fall back to src
    const srcMatch = attrs.match(/src=["']([^"']+)["']/i);
    if (srcMatch) {
      urls.push(srcMatch[1]);
    }
  }

  // Fix relative URLs
  return urls.map(u => {
    if (isAppCachedImageUrl(u)) return u;
    if (u.startsWith("//")) return "https:" + u;
    if (u.startsWith("/") && baseOrigin) return baseOrigin + u;
    return u;
  });
}

// Map of (absolute) image URL → caption, from <img alt="…"> (the hydration
// pipeline puts each gallery photo's caption in its alt). alt was HTML-escaped
// on write, so decode the 5 standard entities back for display.
function decodeEntities(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}
function extractCaptions(html: string, baseOrigin = ""): Record<string, string> {
  const map: Record<string, string> = {};
  const imgRe = /<img([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = imgRe.exec(html)) !== null) {
    const attrs = m[1];
    const alt = attrs.match(/alt=["']([^"']+)["']/i)?.[1];
    if (!alt) continue;
    let url =
      srcsetLargest(attrs.match(/srcset=["']([^"']+)["']/i)?.[1]) ||
      attrs.match(/src=["']([^"']+)["']/i)?.[1];
    if (!url) continue;
    if (url.startsWith("//")) url = "https:" + url;
    else if (url.startsWith("/") && baseOrigin) url = baseOrigin + url;
    map[url] = decodeEntities(alt);
  }
  return map;
}
function srcsetLargest(srcset?: string): string | undefined {
  if (!srcset) return undefined;
  const c = srcset.split(",").map((s) => s.trim().split(/\s+/)[0]).filter(Boolean);
  return c[c.length - 1];
}

// Check actual pixel dimensions of an image URL — returns true if large enough to be content
function isLargeImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    img.referrerPolicy = "no-referrer";
    const timer = setTimeout(() => resolve(false), 5000); // timeout = skip
    img.onload = () => {
      clearTimeout(timer);
      resolve(img.naturalWidth >= 300 && img.naturalHeight >= 200);
    };
    img.onerror = () => { clearTimeout(timer); resolve(false); };
    img.src = url;
  });
}

export function dedupeImages(raw: string[]): string[] {
  const SKIP = /icon|logo|favicon|badge|button|share|social|pixel|tracker|avatar|spinner|1x1|\.gif$/i;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const u = safeImageUrl(item);
    if (!u || SKIP.test(u)) continue;
    const parsed = safeHttpUrl(u);
    const key = parsed ? parsed.origin + parsed.pathname : u;
    if (!seen.has(key)) { seen.add(key); out.push(u); }
  }
  return out;
}

export default function ImageLightbox({ previewImage, articleId, articleUrl, cachedContent, contentSource, onClose }: ImageLightboxProps) {
  const safePreview = safeImageUrl(previewImage);
  const [images, setImages] = useState<string[]>(safePreview ? [safePreview] : []);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState(0);
  const touchStartX = useRef(0);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        let html = "";
        let baseOrigin = "";
        try { baseOrigin = new URL(articleUrl).origin; } catch { /* Keep the default origin for an invalid article URL. */ }

        const isNewsletter = articleUrl.startsWith("newsletter://");
        const FULL_SOURCES = ['web', 'newsletter'];

        // Newsletters: content IS the full HTML email — use it directly, no fetch needed
        // Web: use cached content if available
        if (cachedContent && cachedContent.length > 200 && FULL_SOURCES.includes(contentSource || '')) {
          html = cachedContent;
        } else if (articleId) {
          // 1. Try existing DB content first (fast path). A failed lookup
          // (e.g. 404) falls through to the fresh fetch below, like the old
          // ignored-error destructure did.
          let article: ArticleRow | null = null;
          try {
            article = await http.get<ArticleRow>(`/api/articles/${articleId}`);
          } catch { /* fall through */ }

          if (article?.content && article.content.length > 200 && FULL_SOURCES.includes(article.content_source)) {
            html = article.content;
          } else if (!isNewsletter) {
            // 2. For regular articles: fetch full content via the API (images_only=true skips AI fallback)
            try {
              const json = await http.post<{ raw_html?: string; content?: string }>("/api/articles/fetch-content", {
                url: articleUrl,
                article_id: articleId,
                images_only: true,
              });
              html = json?.raw_html || json?.content || "";
            } catch { /* non-2xx → keep html empty, same as the old resp.ok check */ }
          }
        }

        if (!cancelled && html) {
          const extracted = extractImages(html, baseOrigin);
          if (!cancelled) setCaptions(extractCaptions(html, baseOrigin));
          const candidates = dedupeImages([previewImage, ...extracted]);

          // Filter by actual pixel size (≥300×200) — runs in parallel
          const checks = await Promise.all(candidates.map(isLargeImage));
          const large = candidates.filter((_, i) => checks[i]);

          if (!cancelled) {
            const finalImages = large.length > 0 ? large : (safePreview ? [safePreview] : []);
            setImages(finalImages);
          }
        }
      } catch (err) {
        console.error("[ImageLightbox] Failed to load images:", err);
        if (!cancelled) setImages(safePreview ? [safePreview] : []);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    run();
    return () => { cancelled = true; };
  }, [articleId, articleUrl, previewImage, safePreview]);

  const prev = useCallback(() => {
    if (index > 0) { setDirection(-1); setIndex(i => i - 1); }
  }, [index]);

  const next = useCallback(() => {
    if (index < images.length - 1) { setDirection(1); setIndex(i => i + 1); }
  }, [index, images.length]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === "ArrowLeft") prev();
      if (e.key === "ArrowRight") next();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose, prev, next]);

  const variants = {
    enter: (d: number) => ({ x: d > 0 ? "100%" : "-100%", opacity: 0 }),
    center: { x: 0, opacity: 1 },
    exit: (d: number) => ({ x: d > 0 ? "-100%" : "100%", opacity: 0 }),
  };

  return (
    <Modal label="Image viewer" onClose={onClose}><div
      className="fixed inset-0 z-[100] bg-black/90 flex items-center justify-center"
      onClick={onClose}
      onTouchStart={(e) => { touchStartX.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => {
        const dx = e.changedTouches[0].clientX - touchStartX.current;
        if (dx > 50) prev(); else if (dx < -50) next();
      }}
    >
      {/* Close */}
      <button
        className="absolute top-4 right-4 z-10 p-2 rounded-full bg-black/40 hover:bg-black/60 transition-colors"
        onClick={onClose}
      >
        <X className="w-5 h-5 text-white" />
      </button>

      {/* Counter / loading badge */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2 px-3 py-1 rounded-full bg-black/40 text-white text-sm">
        {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        <span>
          {images.length > 1
            ? `${index + 1} / ${images.length}`
            : loading
            ? "Loading images…"
            : ""}
        </span>
      </div>

      {/* Prev */}
      {index > 0 && (
        <button
          className="absolute left-3 z-10 p-2 rounded-full bg-black/40 hover:bg-black/60 transition-colors"
          onClick={(e) => { e.stopPropagation(); prev(); }}
        >
          <ChevronLeft className="w-6 h-6 text-white" />
        </button>
      )}

      {/* Image */}
      <div
        className="relative w-full h-full flex items-center justify-center overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {images.length > 0 ? (
          <AnimatePresence initial={false} custom={direction} mode="popLayout">
            <motion.img
              key={index}
              custom={direction}
              variants={variants}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ type: "spring", stiffness: 300, damping: 30 }}
              src={images[index]}
              alt=""
              referrerPolicy="no-referrer"
              className="max-w-[92vw] max-h-[88vh] object-contain rounded-lg shadow-2xl select-none"
              draggable={false}
              onError={(e) => { (e.target as HTMLImageElement).style.opacity = "0.2"; }}
            />
          </AnimatePresence>
        ) : !loading ? (
          <div className="flex flex-col items-center gap-3 text-white/60">
            <ImageOff className="w-10 h-10" />
            <p className="text-sm">No images found in this article</p>
          </div>
        ) : null}
        {captions[images[index]] && (
          <div className="absolute bottom-0 left-0 right-0 px-4 py-3 bg-gradient-to-t from-black/70 to-transparent pointer-events-none">
            <p className="text-white/90 text-sm leading-snug max-w-3xl mx-auto text-center">{captions[images[index]]}</p>
          </div>
        )}
      </div>

      {/* Next */}
      {index < images.length - 1 && (
        <button
          className="absolute right-3 z-10 p-2 rounded-full bg-black/40 hover:bg-black/60 transition-colors"
          onClick={(e) => { e.stopPropagation(); next(); }}
        >
          <ChevronRight className="w-6 h-6 text-white" />
        </button>
      )}

      {/* Dots */}
      {images.length > 1 && (
        <div className="absolute bottom-5 left-1/2 -translate-x-1/2 flex gap-1.5">
          {images.map((_, i) => (
            <button
              key={i}
              onClick={(e) => { e.stopPropagation(); setDirection(i > index ? 1 : -1); setIndex(i); }}
              className={`h-1.5 rounded-full transition-all ${i === index ? "bg-white w-3" : "bg-white/40 w-1.5"}`}
            />
          ))}
        </div>
      )}
    </div></Modal>
  );
}
