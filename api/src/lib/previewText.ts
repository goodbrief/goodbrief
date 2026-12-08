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

type TextHideState = { font: boolean; color: boolean; indent: boolean };
const VISIBLE_TEXT: TextHideState = { font: false, color: false, indent: false };

/** Split hiding into "subtree" (the element and everything inside it is invisible, e.g.
 * display:none) and "text" (inherited text styling such as font-size:0, transparent color or
 * off-screen text-indent, which descendants can override with their own visible values). */
type HideInfo = { subtree: boolean; text: Partial<TextHideState> };

function classifyStyleDeclarations(decls: Map<string, string>): HideInfo {
  const text: Partial<TextHideState> = {};
  let subtree = false;
  if (decls.get("display") === "none") subtree = true;
  const visibility = decls.get("visibility");
  if (visibility === "hidden" || visibility === "collapse") subtree = true;
  if (decls.get("mso-hide") === "all") subtree = true;
  const opacity = decls.get("opacity");
  if (opacity !== undefined && ZERO_NUMBER.test(opacity)) subtree = true;
  if (isZeroScaleTransform(decls.get("transform"))) subtree = true;
  const pos = decls.get("position");
  if ((pos === "absolute" || pos === "fixed") && ["left", "top", "right", "bottom"].some((s) => OFFSCREEN_NEG.test(decls.get(s) || ""))) subtree = true;
  const overflow = decls.get("overflow");
  const overflowX = decls.get("overflow-x");
  const overflowY = decls.get("overflow-y");
  const clipX = overflow === "hidden" || overflow === "clip" || overflowX === "hidden" || overflowX === "clip";
  const clipY = overflow === "hidden" || overflow === "clip" || overflowY === "hidden" || overflowY === "clip";
  const isZeroLen = (value: string | undefined) => value !== undefined && ZERO_LENGTH.test(value);
  if (clipX && (isZeroLen(decls.get("width")) || isZeroLen(decls.get("max-width")))) subtree = true;
  if (clipY && isZeroLen(decls.get("max-height"))) subtree = true;
  if (clipY && isZeroLen(decls.get("height"))) {
    // Preserve responsive aspect-ratio wrappers (height: 0; padding-bottom: 56.25%; overflow: hidden).
    const padTop = decls.get("padding-top");
    const padBottom = decls.get("padding-bottom");
    const hasVerticalPadding = (padTop !== undefined && !ZERO_LENGTH.test(padTop))
      || (padBottom !== undefined && !ZERO_LENGTH.test(padBottom));
    if (!hasVerticalPadding) subtree = true;
  }
  const clip = decls.get("clip");
  if (clip && CLIP_ZERO.test(clip)) subtree = true;
  const clipPath = decls.get("clip-path");
  if (clipPath && CLIP_PATH_HIDDEN.test(clipPath)) subtree = true;
  const fontSize = decls.get("font-size");
  if (fontSize !== undefined) text.font = ZERO_LENGTH.test(fontSize) || SUB_1PX_FONT.test(fontSize);
  const color = decls.get("color");
  if (color !== undefined) text.color = isTransparentColor(color);
  const indent = decls.get("text-indent");
  if (indent !== undefined) text.indent = OFFSCREEN_NEG.test(indent);
  return { subtree, text };
}

function classifyInlineStyle(style: string): HideInfo {
  if (!style) return { subtree: false, text: {} };
  return classifyStyleDeclarations(parseStyleDeclarations(style));
}

/** True when an inline style or CSS declaration block hides content from human readers. */
export function isHiddenStyle(style: string): boolean {
  const info = classifyInlineStyle(style);
  return info.subtree || Object.values(info.text).some(Boolean);
}

/** Remove @media/@supports/... blocks (including nested ones) and statement at-rules such as
 * @import, so only unconditional rules are considered. Brace-aware: a regex that allows one level
 * of nesting leaks rules out of nested @media blocks (e.g. dark-mode rules inside a dark-mode
 * block that itself contains a nested @media). */
function stripAtRules(css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const at = css.indexOf("@", i);
    if (at === -1) { out += css.slice(i); break; }
    out += css.slice(i, at);
    let j = at;
    while (j < css.length && css[j] !== "{" && css[j] !== ";") j++;
    if (j >= css.length) break;
    if (css[j] === ";") { i = j + 1; continue; }
    let depth = 0;
    for (; j < css.length; j++) {
      if (css[j] === "{") depth++;
      else if (css[j] === "}") {
        depth--;
        if (depth === 0) { j++; break; }
      }
    }
    i = j;
  }
  return out;
}

type CssHiding = { subtree: WeakSet<Element>; text: WeakMap<Element, Partial<TextHideState>> };
const cssHidingCache = new WeakMap<object, CssHiding>();

/** Collect elements targeted by unconditional hiding rules in inline <style> blocks, split into
 * subtree hiding and inherited text hiding. */
export function collectCssHiding(root: ParentNode): CssHiding {
  const cached = cssHidingCache.get(root as object);
  if (cached) return cached;
  const result: CssHiding = { subtree: new WeakSet(), text: new WeakMap() };
  for (const style of Array.from(root.querySelectorAll("style"))) {
    const css = stripAtRules((style.textContent || "").replace(/\/\*[\s\S]*?\*\//g, ""));
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const info = classifyStyleDeclarations(parseStyleDeclarations(rule[2]));
      const declaresText = Object.keys(info.text).length > 0;
      if (!info.subtree && !declaresText) continue;
      let matches: Element[];
      try { matches = Array.from(root.querySelectorAll(rule[1].trim())); } catch { continue; /* invalid CSS */ }
      for (const el of matches) {
        if (info.subtree) result.subtree.add(el);
        if (declaresText) {
          result.text.set(el, { ...result.text.get(el), ...info.text });
        }
      }
    }
  }
  cssHidingCache.set(root as object, result);
  return result;
}

const TEXT_HIDDEN_CLASSES = new Set(["text-transparent"]);

function classTokens(el: Element): string[] {
  const cls = el.getAttribute("class");
  return cls ? cls.trim().split(/\s+/).map((c) => c.toLowerCase()) : [];
}

/** True when an element itself and all its descendants are hidden (attribute, hidden utility class,
 * inline style, or unconditional stylesheet rule such as display:none). */
export function isSubtreeHiddenElement(el: Element, cssSubtree?: WeakSet<Element>): boolean {
  if (el.hasAttribute("hidden")) return true;
  if ((el.getAttribute("aria-hidden") || "").trim().toLowerCase() === "true") return true;
  if (classTokens(el).some((c) => HIDDEN_CLASSES.has(c) && !TEXT_HIDDEN_CLASSES.has(c))) return true;
  if (classifyInlineStyle(el.getAttribute("style") || "").subtree) return true;
  return cssSubtree ? cssSubtree.has(el) : false;
}

/** Inherited text-visibility overrides declared on this element (stylesheet rules, classes, inline style). */
function ownTextOverrides(el: Element, root: ParentNode | null): Partial<TextHideState> {
  const out: Partial<TextHideState> = {};
  if (root) Object.assign(out, collectCssHiding(root).text.get(el));
  if (classTokens(el).some((c) => TEXT_HIDDEN_CLASSES.has(c))) out.color = true;
  Object.assign(out, classifyInlineStyle(el.getAttribute("style") || "").text);
  return out;
}

/** Effective inherited text visibility for an element's own text nodes. */
export function resolveTextHideState(el: Element, inherited: TextHideState, root: ParentNode | null): TextHideState {
  return { ...inherited, ...ownTextOverrides(el, root) };
}

export function isTextHidden(state: TextHideState): boolean {
  return state.font || state.color || state.indent;
}

export { VISIBLE_TEXT };
export type { TextHideState };

/** Drop wrappers whose own inherited text styling hides text (font-size:0, transparent color,
 * off-screen text-indent) and that have no remaining content, so hidden leaf elements disappear
 * entirely while layout wrappers with visible children or images stay. */
export function removeEmptiedTextHiddenElements(root: ParentNode, styleRoot: ParentNode | null): void {
  for (const el of Array.from(root.querySelectorAll("*")).reverse()) {
    if (el.childNodes.length > 0) continue;
    if (["img", "br", "hr", "td", "th", "tr", "table", "tbody", "thead"].includes(el.tagName.toLowerCase())) continue;
    if (isTextHidden(resolveTextHideState(el, VISIBLE_TEXT, styleRoot))) el.parentNode?.removeChild(el);
  }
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

type StackItem = Node | string | { blockEnd: true } | { anchorEnd: string; lenBefore: number } | { textNode: Text; text: TextHideState };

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
  const css = collectCssHiding(root);
  const chunks: string[] = [];
  let visibleLength = 0;
  const pushNewlineIfNeeded = () => {
    if (!chunks.length) return;
    if (!chunks[chunks.length - 1].endsWith("\n")) chunks.push("\n");
  };
  // Iterative: deeply nested untrusted markup cannot overflow our stack.
  const pending: StackItem[] = Array.from(root.childNodes, (node): StackItem => ({ textNode: node as Text, text: VISIBLE_TEXT })).reverse();
  while (pending.length) {
    let node = pending.pop()!;
    let textState = VISIBLE_TEXT;
    if (typeof node === "object" && "textNode" in node) {
      textState = node.text;
      node = node.textNode;
    }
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
      if (isTextHidden(textState)) continue;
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
    const hidden = isSubtreeHiddenElement(el, css.subtree);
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
    const childText = resolveTextHideState(el, textState, root);
    const children = el.childNodes;
    for (let i = children.length - 1; i >= 0; i--) pending.push({ textNode: children[i] as Text, text: childText });
  }
  return normalizeVisibleText(chunks.join(""), preserveBreaks);
}

/** Count code points, never split a surrogate pair or an HTML entity. */
export function truncatePreview(text: string, maxLen = 200): string {
  const chars = Array.from(text);
  return chars.length > maxLen ? chars.slice(0, maxLen).join("").trimEnd() + "…" : text;
}
