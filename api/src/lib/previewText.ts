import { nonTextControls } from "./controlCharacters.js";
import { safeExternalUrl } from "./html.js";

const invisibleUnicodeChars = new RegExp(
  String.raw`[${nonTextControls}\u007F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]`,
  "gu",
);
// Keep ZWJ (U+200D) only when joining emoji pictographs; strip standalone or text-splitting ZWJ.
const nonEmojiZwj = /(?<!(?:\p{Extended_Pictographic}\uFE0F?|[\u{1F3FB}-\u{1F3FF}]))\u200D|\u200D(?!\p{Extended_Pictographic})/gu;

/** Strip invisible/bidi/tag Unicode and non-text C0/DEL controls while keeping ZWNJ and emoji ZWJ sequences. */
export function stripInvisibleUnicode(text: string): string {
  if (!text) return "";
  return text.replace(invisibleUnicodeChars, "").replace(nonEmojiZwj, "");
}

/** Shared browser/server preview and visible-text extraction. Parsing must be inert
 * (no scripts/resources). Text extraction only, NOT an HTML sanitizer. Never render its result as HTML.
 */
export type PreviewParser = (html: string) => DocumentFragment;
export interface VisibleTextOptions {
  encodedHtml?: boolean;
  emailPreheader?: boolean;
  preserveBreaks?: boolean;
  links?: "none" | "marker" | "inline";
  images?: "none" | "marker" | "recap";
}

export const OMIT_HTML_TAGS: ReadonlySet<string> = new Set([
  "head", "title", "style", "script", "noscript", "template", "xml", "svg", "math", "iframe", "object", "embed",
]);
const LINE_BLOCKS = new Set([
  "p", "div", "hr", "li", "ul", "ol", "table", "tr", "section", "article", "header", "footer", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "pre",
]);
const CELL_BLOCKS = new Set(["td", "th"]);
const HIDDEN_CLASSES = new Set([
  "hidden", "sr-only", "visually-hidden", "visuallyhidden", "screen-reader-text",
  "d-none", "invisible", "opacity-0", "offscreen", "preheader", "text-transparent",
]);
const ZERO_NUMBER = /^[+-]?(?:0+(?:\.0+)?|\.0+)%?$/;
const ZERO_LENGTH = /^(?:0+(?:\.0+)?|\.0+)(?:[a-z%]+)?$/;
const SUB_1PX_FONT = /^\+?(?:0+(?:\.\d+)?|\.\d+)(?:px|pt)$/;
const TRANSPARENT_HEX = /^#(?:[0-9a-f]{3}0|[0-9a-f]{6}00)$/;
const ALPHA_COLOR_FN = /^(?:rgba?|hsla?)\(([^()]+)\)$/;
const SCALE_FN = /(?:^|[\s)])(scale(?:x|y|3d)?)\(([^()]+)\)/g;
const OFFSCREEN_NEG = /^-(?:[1-9]\d{2,}(?:\.\d+)?(?:px|pt)|(?:[2-9]\d|\d{3,})(?:\.\d+)?(?:em|rem|vw|vh|%))$/;
const CLIP_ZERO = /^rect\(\s*0(?:[a-z%]+)?[\s,]+0(?:[a-z%]+)?[\s,]+0(?:[a-z%]+)?[\s,]+0(?:[a-z%]+)?\s*\)$/;
const CLIP_PATH_HIDDEN = /^inset\(\s*(?:50|100)%\s*\)$/;

function isTransparentColor(color: string | undefined): boolean {
  if (!color) return false;
  if (color === "transparent" || TRANSPARENT_HEX.test(color)) return true;
  const match = ALPHA_COLOR_FN.exec(color);
  if (!match) return false;
  const inner = match[1].trim();
  const slash = inner.indexOf("/");
  if (slash !== -1) return ZERO_NUMBER.test(inner.slice(slash + 1).trim());
  const parts = inner.split(",");
  return parts.length === 4 && ZERO_NUMBER.test(parts[3].trim());
}

function isZeroScaleTransform(transform: string | undefined): boolean {
  if (!transform) return false;
  for (const match of transform.matchAll(SCALE_FN)) {
    const fn = match[1];
    const args = match[2].split(",").map((a) => a.trim());
    if ((fn === "scalex" || fn === "scaley") && args.length === 1 && ZERO_NUMBER.test(args[0])) return true;
    if (fn === "scale" && (args.length === 1 || args.length === 2) && args.some((a) => ZERO_NUMBER.test(a))) return true;
    if (fn === "scale3d" && args.length === 3 && (ZERO_NUMBER.test(args[0]) || ZERO_NUMBER.test(args[1]))) return true;
  }
  return false;
}

function parseStyleDeclarations(style: string): Map<string, string> {
  const decls = new Map<string, { value: string; important: boolean }>();
  const cleaned = style.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const part of cleaned.split(";")) {
    const colon = part.indexOf(":");
    if (colon <= 0) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    if (!prop) continue;
    const rawVal = part.slice(colon + 1).trim();
    const important = /!important\s*$/i.test(rawVal);
    const value = rawVal.replace(/\s*!important\s*$/i, "").trim().toLowerCase();
    const existing = decls.get(prop);
    if (!existing || important || !existing.important) {
      decls.set(prop, { value, important });
    }
  }
  const out = new Map<string, string>();
  for (const [k, v] of decls) out.set(k, v.value);
  return out;
}

/** True when an inline style or CSS declaration block hides content from human readers. */
export function isHiddenStyle(style: string): boolean {
  if (!style) return false;
  const decls = parseStyleDeclarations(style);
  if (decls.get("display") === "none") return true;
  const visibility = decls.get("visibility");
  if (visibility === "hidden" || visibility === "collapse") return true;
  if (decls.get("mso-hide") === "all") return true;
  const opacity = decls.get("opacity");
  if (opacity !== undefined && ZERO_NUMBER.test(opacity)) return true;
  const fontSize = decls.get("font-size");
  if (fontSize !== undefined && (ZERO_LENGTH.test(fontSize) || SUB_1PX_FONT.test(fontSize))) return true;
  if (isTransparentColor(decls.get("color"))) return true;
  if (isZeroScaleTransform(decls.get("transform"))) return true;
  const pos = decls.get("position");
  if ((pos === "absolute" || pos === "fixed") && ["left", "top", "right", "bottom"].some((s) => OFFSCREEN_NEG.test(decls.get(s) || ""))) return true;
  if (OFFSCREEN_NEG.test(decls.get("text-indent") || "")) return true;
  const overflow = decls.get("overflow");
  const overflowX = decls.get("overflow-x");
  const overflowY = decls.get("overflow-y");
  const clipX = overflow === "hidden" || overflow === "clip" || overflowX === "hidden" || overflowX === "clip";
  const clipY = overflow === "hidden" || overflow === "clip" || overflowY === "hidden" || overflowY === "clip";
  const isZeroLen = (value: string | undefined) => value !== undefined && ZERO_LENGTH.test(value);
  if (clipX && (isZeroLen(decls.get("width")) || isZeroLen(decls.get("max-width")))) return true;
  if (clipY && isZeroLen(decls.get("max-height"))) return true;
  if (clipY && isZeroLen(decls.get("height"))) {
    // Preserve responsive aspect-ratio wrappers (height: 0; padding-bottom: 56.25%; overflow: hidden).
    const padTop = decls.get("padding-top");
    const padBottom = decls.get("padding-bottom");
    const hasVerticalPadding = (padTop !== undefined && !ZERO_LENGTH.test(padTop))
      || (padBottom !== undefined && !ZERO_LENGTH.test(padBottom));
    if (!hasVerticalPadding) return true;
  }
  const clip = decls.get("clip");
  if (clip && CLIP_ZERO.test(clip)) return true;
  const clipPath = decls.get("clip-path");
  if (clipPath && CLIP_PATH_HIDDEN.test(clipPath)) return true;
  return false;
}

/** Collect elements targeted by unconditional hiding rules in inline <style> blocks. */
export function collectCssHidden(root: ParentNode): WeakSet<Element> {
  const cssHidden = new WeakSet<Element>();
  for (const style of Array.from(root.querySelectorAll("style"))) {
    const css = (style.textContent || "")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@[^{;]+\{(?:[^{}]|\{[^{}]*\})*\}/g, "")
      .replace(/@[^;]+;/g, "");
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!isHiddenStyle(rule[2])) continue;
      try { root.querySelectorAll(rule[1].trim()).forEach((el) => cssHidden.add(el)); } catch { /* invalid CSS */ }
    }
  }
  return cssHidden;
}

/** True when an element is hidden via attribute, hidden utility class, inline style, or unconditional stylesheet rule. */
export function isHiddenElement(el: Element, cssHidden?: WeakSet<Element>): boolean {
  if (el.hasAttribute("hidden")) return true;
  if ((el.getAttribute("aria-hidden") || "").trim().toLowerCase() === "true") return true;
  const cls = el.getAttribute("class");
  if (cls && cls.trim().split(/\s+/).some((c) => HIDDEN_CLASSES.has(c.toLowerCase()))) return true;
  if (isHiddenStyle(el.getAttribute("style") || "")) return true;
  return cssHidden ? cssHidden.has(el) : false;
}

export function normalizePreviewText(text: string): string {
  return stripInvisibleUnicode(text)
    .replace(/\s+/g, " ").trim();
}

function normalizeVisibleText(text: string, preserveBreaks: boolean): string {
  if (!preserveBreaks) return normalizePreviewText(text);
  return stripInvisibleUnicode(text)
    .replace(/\r\n?/g, "\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function safeImageSrc(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/api/storage/cached-image/")) return trimmed;
  return safeExternalUrl(trimmed);
}

function isTrackingPixel(el: Element): boolean {
  const w = (el.getAttribute("width") || "").trim().replace(/px$/i, "");
  const h = (el.getAttribute("height") || "").trim().replace(/px$/i, "");
  return w === "0" || w === "1" || h === "0" || h === "1";
}

type StackItem = Node | string | { blockEnd: true } | { anchorEnd: string; lenBefore: number };

export function previewText(raw: string, parse: PreviewParser, options: VisibleTextOptions = {}): string {
  if (!raw) return "";
  const preserveBreaks = options.preserveBreaks === true;
  const links = options.links || "none";
  const images = options.images || "none";
  let html = raw;
  // RSS sometimes wraps HTML in an XML entity layer outside CDATA.
  // Do not recursively decode ordinary text containing literal angle brackets.
  if (options.encodedHtml && !/<[a-z!/?][^>]*>/i.test(html) && /&lt;\/?[a-z][\s\S]*?&gt;/i.test(html)) {
    html = parse(html).textContent || "";
  }
  if (!/<[a-z!/?][^>]*>|&(?:#\d+|#x[\da-f]+|[a-z]+);/i.test(html)) {
    return normalizeVisibleText(html, preserveBreaks);
  }
  const root = parse(html);
  const cssHidden = collectCssHidden(root);
  const chunks: string[] = [];
  let visibleLength = 0;
  const pushNewlineIfNeeded = () => {
    if (!chunks.length) return;
    if (!chunks[chunks.length - 1].endsWith("\n")) chunks.push("\n");
  };
  // Iterative: deeply nested untrusted markup cannot overflow our stack.
  const pending: StackItem[] = Array.from(root.childNodes).reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (typeof node === "string") { chunks.push(node); continue; }
    if (!("nodeType" in node)) {
      if ("blockEnd" in node) {
        pushNewlineIfNeeded();
      } else if (visibleLength > node.lenBefore) {
        chunks.push(` (${node.anchorEnd})`);
      }
      continue;
    }
    if (node.nodeType === 3) {
      const text = stripInvisibleUnicode(node.textContent || "");
      chunks.push(text);
      visibleLength += text.trim().length;
      continue;
    }
    if (node.nodeType !== 1) continue; // comments include Outlook's 96-DPI XML
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (OMIT_HTML_TAGS.has(tag) || /^(?:o|v|w):/.test(tag)) continue;
    const style = el.getAttribute("style") || "";
    const hidden = isHiddenElement(el, cssHidden);
    // Email preheaders are intentionally hidden, but are the publisher's
    // preferred inbox excerpt. Only consider leading, recognizable candidates;
    // never take a hidden footer or blindly include all display:none content.
    const namedPreheader = /(?:^|[\s_-])(?:preheader|preview[-_]?text)(?:$|[\s_-])/i.test(
      (el.getAttribute("class") || "") + " " + (el.getAttribute("id") || ""));
    const inboxStyle = hidden && /(?:max-height\s*:\s*0(?:px)?(?:\s|;|$)|font-size\s*:\s*[01]px)/i.test(style);
    if (options.emailPreheader && visibleLength < 60 && ["div", "span"].includes(tag) && (namedPreheader || inboxStyle)) {
      const intro = previewText(el.innerHTML, parse).trim();
      if (intro.length >= 12) return intro;
    }
    if (hidden) continue;
    if (tag === "br") {
      chunks.push(preserveBreaks ? "\n" : " ");
      continue;
    }
    if (tag === "img") {
      if (images !== "none" && !isTrackingPixel(el)) {
        const src = safeImageSrc(el.getAttribute("src") || "");
        const alt = normalizePreviewText(el.getAttribute("alt") || "");
        if (images === "recap" && (alt || src)) {
          const marker = ` [image${alt ? ": " + alt : ""}${src ? " — " + src : ""}] `;
          chunks.push(marker);
          visibleLength += marker.trim().length;
        } else if (images === "marker" && src && src.length >= 10) {
          const marker = ` IMG:${src} `;
          chunks.push(marker);
          visibleLength += marker.trim().length;
        }
      }
      continue;
    }
    const isLineBlock = LINE_BLOCKS.has(tag);
    const isCellBlock = CELL_BLOCKS.has(tag);
    if (isLineBlock) {
      if (preserveBreaks) {
        pushNewlineIfNeeded();
        pending.push({ blockEnd: true });
      } else {
        chunks.push(" ");
        pending.push(" ");
      }
    } else if (isCellBlock) {
      chunks.push(" ");
      pending.push(" ");
    }
    if (tag === "a" && links !== "none") {
      const href = safeExternalUrl((el.getAttribute("href") || "").trim());
      if (href) {
        if (links === "marker" && href.length >= 10) {
          chunks.push(` LINK:${href} `);
          visibleLength += href.length;
        } else if (links === "inline") {
          pending.push({ anchorEnd: href, lenBefore: visibleLength });
        }
      }
    }
    const children = el.childNodes;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
  return normalizeVisibleText(chunks.join(""), preserveBreaks);
}

/** Count code points, never split a surrogate pair or an HTML entity. */
export function truncatePreview(text: string, maxLen = 200): string {
  const chars = Array.from(text);
  return chars.length > maxLen ? chars.slice(0, maxLen).join("").trimEnd() + "…" : text;
}
