import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";
import {
  OMIT_HTML_TAGS,
  VISIBLE_TEXT,
  isSubtreeHiddenElement,
  isTextHidden,
  resolveTextHideState,
  stripInvisibleUnicode,
  removeEmptiedTextHiddenElements,
  type TextHideState,
} from "../../api/src/lib/previewText";
import { keepSafeLayoutAttributes } from "../../api/src/lib/layoutAttributes";
import { safeHttpUrl } from "./embeddedMedia";

/** Effective inherited text visibility (font-size:0, transparent color, off-screen text-indent)
 * for a text node, following ancestor inline styles. Stylesheet rules are not consulted here;
 * <style> blocks are removed by this sanitizer. */
function textHideStateFor(node: Node): TextHideState {
  const chain: Element[] = [];
  for (let el = node.parentElement; el; el = el.parentElement) chain.push(el);
  let state = VISIBLE_TEXT;
  for (let i = chain.length - 1; i >= 0; i--) state = resolveTextHideState(chain[i], state, null);
  return state;
}

export { marked };

export type SanitizeHtmlMode = "article" | "ai_markdown";

export interface SanitizeHtmlOptions {
  mode?: SanitizeHtmlMode;
  /** Exact image URLs permitted in ai_markdown mode (e.g. server-signed attachments). */
  allowedImageUrls?: ReadonlySet<string>;
}

const CACHED_IMAGE_PATH_RE = /^\/api\/storage\/cached-image\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|webp|gif|avif)$/i;
const MAILTO_RE = /^mailto:[^\s<>"]+$/i;
const HIDDEN_OPTION_RE = /^(?:option|optgroup|datalist)$/i;
const ALLOWED_CLASSES = new Set(["ai-summary", "article-gallery", "gb-figure", "gb-caption", "gb-caption-src"]);

const FORBID_TAGS = [
  ...OMIT_HTML_TAGS,
  "applet", "base", "meta", "link",
  "form", "input", "button", "textarea", "select", "option", "optgroup", "fieldset", "legend", "datalist", "output",
  "audio", "video", "source", "track",
];

const FORBID_ATTR = [
  "style", "id", "hidden", "aria-hidden",
  "formaction", "srcdoc", "background", "ping", "poster", "srcset",
  "xmlns", "xlink:href",
];

const SANITIZE_CONFIG = {
  USE_PROFILES: { html: true },
  FORBID_TAGS,
  FORBID_ATTR,
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: ["target", "rel", "referrerpolicy"],
  ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|\/api\/storage\/cached-image\/)/i,
};

/** True when `raw` points to GoodBrief's own cached-image route with no query/hash. */
export function isAppCachedImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (CACHED_IMAGE_PATH_RE.test(trimmed)) return true;
  const url = safeHttpUrl(trimmed);
  if (!url || url.search || url.hash || !CACHED_IMAGE_PATH_RE.test(url.pathname)) return false;
  const appOrigin = typeof window !== "undefined" ? safeHttpUrl(window.location?.origin || "")?.origin : undefined;
  const apiOrigin = safeHttpUrl(String(import.meta.env?.VITE_API_URL || ""))?.origin;
  return Boolean((appOrigin && url.origin === appOrigin) || (apiOrigin && url.origin === apiOrigin));
}

function discloseMismatchedUrlText(el: Element, href: string, hrefUrl: URL | null): void {
  const text = stripInvisibleUnicode(
    Array.from(el.childNodes, (n) => (
      (n.nodeType === 1 && isSubtreeHiddenElement(n as Element)) || (n.nodeType === 3 && isTextHidden(textHideStateFor(n)))
        ? "" : n.textContent || "")).join(""),
  ).trim();
  if (!/^https?:\/\//i.test(text)) return;
  const textUrl = safeHttpUrl(text.split(/\s+/)[0]);
  if (!textUrl) return;
  const dest = hrefUrl ? hrefUrl.hostname.toLowerCase().replace(/^www\./, "") : href.trim();
  const shown = textUrl.hostname.toLowerCase().replace(/^www\./, "");
  if (hrefUrl && shown === dest && !textUrl.username) return;
  if (text.endsWith(` (${dest})`)) return;
  el.appendChild(el.ownerDocument.createTextNode(` (${dest})`));
}

const DEFAULT_OPTIONS: { mode: SanitizeHtmlMode; allowedImageUrls?: ReadonlySet<string> } = { mode: "article" };
let activeOptions = DEFAULT_OPTIONS;

/** Remove hidden subtrees and text hidden by inherited text styling before DOMPurify runs.
 * DOMPurify drops `style` attributes while parsing, before its element hooks see them, so the
 * decision must be made on the original markup. <style> blocks are removed by this sanitizer and
 * are not consulted. */
function stripHiddenForRendering(html: string): string {
  if (!html.includes("<")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  const stack: { node: Node; text: TextHideState }[] = Array.from(template.content.childNodes, (node) => ({ node, text: VISIBLE_TEXT }));
  while (stack.length) {
    const { node, text } = stack.pop()!;
    if (node.nodeType === 8) {
      node.parentNode?.removeChild(node);
      continue;
    }
    if (node.nodeType === 3) {
      if (isTextHidden(text)) {
        node.parentNode?.removeChild(node);
        continue;
      }
      const original = node.textContent || "";
      const cleaned = stripInvisibleUnicode(original);
      if (cleaned !== original) node.textContent = cleaned;
      continue;
    }
    if (node.nodeType !== 1) continue;
    const el = node as Element;
    if (OMIT_HTML_TAGS.has(el.tagName.toLowerCase()) || isSubtreeHiddenElement(el) || HIDDEN_OPTION_RE.test(el.tagName)) {
      el.parentNode?.removeChild(el);
      continue;
    }
    const childText = resolveTextHideState(el, text, null);
    for (let child = el.firstChild; child; child = child.nextSibling) stack.push({ node: child, text: childText });
  }
  removeEmptiedTextHiddenElements(template.content, null);
  return template.innerHTML;
}

if (DOMPurify.isSupported) {
  // Same layout-attribute rule as the server newsletter sanitizer.
  DOMPurify.addHook("uponSanitizeAttribute", keepSafeLayoutAttributes);
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.nodeType !== 1) return;
    const el = node as Element;

    for (const attr of ["title", "alt"]) {
      const val = el.getAttribute(attr);
      if (val) {
        const cleaned = stripInvisibleUnicode(val);
        if (cleaned !== val) el.setAttribute(attr, cleaned);
      }
    }

    const classAttr = el.getAttribute("class");
    if (classAttr !== null) {
      const kept = classAttr.trim().split(/\s+/).filter((c) => ALLOWED_CLASSES.has(c));
      if (kept.length) el.setAttribute("class", kept.join(" "));
      else el.removeAttribute("class");
    }

    const tag = el.tagName.toLowerCase();
    if (tag === "a") {
      const rawHref = el.getAttribute("href")?.trim() || "";
      const httpUrl = rawHref ? safeHttpUrl(rawHref) : null;
      const isMailto = !httpUrl && MAILTO_RE.test(rawHref);
      if (!httpUrl && !isMailto) {
        el.removeAttribute("href");
        el.removeAttribute("target");
        el.removeAttribute("rel");
        el.removeAttribute("referrerpolicy");
        return;
      }
      if (httpUrl) el.setAttribute("target", "_blank");
      else el.removeAttribute("target");
      el.setAttribute("rel", "noopener noreferrer");
      el.setAttribute("referrerpolicy", "no-referrer");
      discloseMismatchedUrlText(el, rawHref, httpUrl);
      return;
    }

    if (tag === "img") {
      const rawSrc = el.getAttribute("src")?.trim() || "";
      const isAppImage = isAppCachedImageUrl(rawSrc);
      const isHttp = Boolean(safeHttpUrl(rawSrc));
      const allowed = activeOptions.mode === "ai_markdown"
        ? isAppImage || (Boolean(activeOptions.allowedImageUrls?.has(rawSrc)) && isHttp)
        : isAppImage || isHttp;
      if (!allowed) {
        el.parentNode?.removeChild(el);
        return;
      }
      el.setAttribute("referrerpolicy", "no-referrer");
    }
  });
}

/** Parse markdown to HTML using marked's built-in attribute escaping and inline parsing. */
export function parseMarkdown(content: string, opts?: { breaks?: boolean; gfm?: boolean; renderer?: Renderer }): string {
  return marked.parse(content, { breaks: true, gfm: true, ...opts }) as string;
}

/**
 * Single client-side HTML sanitizer for articles and AI-generated Markdown.
 * Reuses shared hidden-element and invisible-Unicode rules from previewText,
 * enforces safe href/src schemes, noopener/noreferrer, referrerpolicy, and
 * URL-text host disclosure.
 */
export function sanitizeHtml(html: string, options?: SanitizeHtmlOptions): string {
  activeOptions = { mode: options?.mode ?? "article", allowedImageUrls: options?.allowedImageUrls };
  try {
    return DOMPurify.sanitize(stripHiddenForRendering(html), SANITIZE_CONFIG);
  } finally {
    activeOptions = DEFAULT_OPTIONS;
  }
}
