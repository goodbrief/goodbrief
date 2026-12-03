import { nonTextControls } from "./controlCharacters.js";

const invisiblePreviewChars = new RegExp(String.raw`[${nonTextControls}\u034F\u007F\u00AD\u200B\uFEFF]`, "g");
/** Shared browser/server preview extraction. Parsing must be inert (no scripts/resources).
 * Text extraction only, NOT an HTML sanitizer. Never render its result as HTML.
 */
export type PreviewParser = (html: string) => DocumentFragment;
const OMIT = new Set(["head", "title", "style", "script", "noscript", "template", "xml", "svg", "math", "iframe", "object"]);
const BLOCK = new Set(["p", "div", "br", "hr", "li", "ul", "ol", "table", "tr", "td", "th", "section", "article", "header", "footer", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "pre"]);
const HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all)\s*(?:!important)?\s*(?:;|$)/i;

export function normalizePreviewText(text: string): string {
  // Keep ZWJ/ZWNJ: meaningful in emoji and several writing systems.
  return text.replace(invisiblePreviewChars, "")
    .replace(/\s+/g, " ").trim();
}

export function previewText(raw: string, parse: PreviewParser, options: { encodedHtml?: boolean; emailPreheader?: boolean } = {}): string {
  if (!raw) return "";
  let html = raw;
  // RSS sometimes wraps HTML in an XML entity layer outside CDATA.
  // Do not recursively decode ordinary text containing literal angle brackets.
  if (options.encodedHtml && !/<[a-z!/?][^>]*>/i.test(html) && /&lt;\/?[a-z][\s\S]*?&gt;/i.test(html)) {
    html = parse(html).textContent || "";
  }
  if (!/<[a-z!/?][^>]*>|&(?:#\d+|#x[\da-f]+|[a-z]+);/i.test(html)) return normalizePreviewText(html);
  const root = parse(html);
  const cssHidden = new WeakSet<Element>();
  // Honor explicitly hidden class rules, never load external stylesheets.
  for (const style of Array.from(root.querySelectorAll("style"))) {
    const css = style.textContent || "";
    if (css.includes("@")) continue; // conditional media rules are not unconditional
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!HIDDEN.test(rule[2])) continue;
      try { root.querySelectorAll(rule[1].trim()).forEach((el) => cssHidden.add(el)); } catch { /* invalid CSS */ }
    }
  }
  const chunks: string[] = [];
  let visibleLength = 0;
  // Iterative: deeply nested untrusted markup cannot overflow our stack.
  const pending: (Node | string)[] = Array.from(root.childNodes).reverse();
  while (pending.length) {
    const node = pending.pop()!;
    if (typeof node === "string") { chunks.push(node); continue; }
    if (node.nodeType === 3) {
      const text = node.textContent || "";
      chunks.push(text); visibleLength += text.trim().length;
      continue;
    }
    if (node.nodeType !== 1) continue; // comments include Outlook's 96-DPI XML
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (OMIT.has(tag) || /^(?:o|v|w):/.test(tag)) continue;
    const style = el.getAttribute("style") || "";
    const hidden = el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true" || HIDDEN.test(style) || cssHidden.has(el);
    // Email preheaders are intentionally hidden, but are the publisher's
    // preferred inbox excerpt. Only consider leading, recognizable candidates;
    // never take a hidden footer or blindly include all display:none content.
    const namedPreheader = /(?:^|[\s_-])(?:preheader|preview[-_]?text)(?:$|[\s_-])/i.test(
      (el.getAttribute("class") || "") + " " + (el.getAttribute("id") || ""));
    const inboxStyle = hidden && /(?:max-height\s*:\s*0(?:px)?(?:\s|;|$)|font-size\s*:\s*[01]px)/i.test(style);
    if (options.emailPreheader && visibleLength < 60 && ["div", "span"].includes(tag) && (namedPreheader || inboxStyle)) {
      const intro = previewText(el.innerHTML, parse).replace(/(?:[\u200C\u200D]\s*){2,}/g, "").trim();
      if (intro.length >= 12) return intro;
    }
    if (hidden) continue;
    if (BLOCK.has(tag)) { chunks.push(" "); pending.push(" "); }
    const children = el.childNodes;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
  return normalizePreviewText(chunks.join(""));
}

/** Count code points, never split a surrogate pair or an HTML entity. */
export function truncatePreview(text: string, maxLen = 200): string {
  const chars = Array.from(text);
  return chars.length > maxLen ? chars.slice(0, maxLen).join("").trimEnd() + "…" : text;
}
