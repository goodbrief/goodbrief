import { inertDom } from "./inertDom.js";
import {
  OMIT_HTML_TAGS,
  VISIBLE_TEXT,
  collectCssHiding,
  isSubtreeHiddenElement,
  isTextHidden,
  removeEmptiedTextHiddenElements,
  resolveTextHideState,
  stripInvisibleUnicode,
  type TextHideState,
} from "./previewText.js";
import { keepSafeLayoutAttributes, type AttributeHookEvent } from "./layoutAttributes.js";

/** Remove non-content tags, comments, hidden subtrees, and invisible Unicode in place.
 * Elements hidden as a whole (display:none, visibility:hidden, opacity:0, ...) are removed with
 * their descendants. Inherited text hiding (font-size:0, transparent color, off-screen text-indent),
 * which email templates put on layout wrappers, only removes the text it actually hides; child
 * elements that set their own visible font size or color, and images, are kept. */
export function pruneHiddenNodes(root: ParentNode, opts: { honorStylesheets?: boolean } = {}): void {
  const css = opts.honorStylesheets ? collectCssHiding(root) : undefined;
  const styleRoot = css ? root : null;
  const stack: { node: Node; text: TextHideState }[] = Array.from(root.childNodes, (node) => ({ node, text: VISIBLE_TEXT }));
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
    const tag = el.tagName.toLowerCase();
    if (OMIT_HTML_TAGS.has(tag) || /^(?:o|v|w):/.test(tag) || isSubtreeHiddenElement(el, css?.subtree)) {
      el.parentNode?.removeChild(el);
      continue;
    }
    for (const attr of ["alt", "title"]) {
      const val = el.getAttribute(attr);
      if (val !== null) {
        const cleaned = stripInvisibleUnicode(val);
        if (cleaned !== val) el.setAttribute(attr, cleaned);
      }
    }
    const childText = resolveTextHideState(el, text, styleRoot);
    for (let child = el.firstChild; child; child = child.nextSibling) {
      stack.push({ node: child, text: childText });
    }
  }
}

/** Synchronously strip hidden HTML elements, comments, non-content tags, and invisible Unicode
 * using jsdom's inert fragment parser (no scripts or external resources). */
export function stripHiddenHtml(html: string, opts: { honorStylesheets?: boolean } = {}): string {
  if (!html) return "";
  if (!html.includes("<")) return stripInvisibleUnicode(html);
  const frag = inertDom().fragment(html);
  pruneHiddenNodes(frag, opts);
  removeEmptiedTextHiddenElements(frag, opts.honorStylesheets ? frag : null);
  const holder = frag.ownerDocument.createElement("template");
  holder.content.appendChild(frag);
  return stripInvisibleUnicode(holder.innerHTML);
}

// Lazy-init: requiring jsdom + dompurify upfront wakes ~30 MB on cold start; this path
// runs on inbound newsletter ingest and MCP newsletter reads.
type Purifier = {
  sanitize: (html: string, opts: Record<string, unknown>) => string;
  addHook: (name: string, cb: (node: Node, event: AttributeHookEvent) => void) => void;
};
let _purify: Purifier | null = null;
async function getPurifier(): Promise<Purifier> {
  if (_purify) return _purify;
  const mod = await import("dompurify");
  const JSDOM = inertDom();
  const window = new JSDOM("").window;
  const DOMPurify = mod.default || (mod as unknown as typeof mod.default);
  const purify = DOMPurify(window as unknown as Parameters<typeof DOMPurify>[0]) as unknown as Purifier;
  // Keep safe presentational layout attributes (width, height, align, ...) that the
  // URI-scheme check would otherwise drop; unsafe values are still removed.
  purify.addHook("uponSanitizeAttribute", keepSafeLayoutAttributes);
  purify.addHook("afterSanitizeAttributes", (node: Node) => {
    if (node.nodeType !== 1) return;
    const el = node as Element;
    // Stylesheet rules were already applied by pruneHiddenNodes before <style> blocks were removed.
    if (isSubtreeHiddenElement(el)) {
      el.parentNode?.removeChild(el);
      return;
    }
    if (el.tagName === "A" && el.hasAttribute("href")) {
      el.setAttribute("target", "_blank");
      el.setAttribute("rel", "noopener noreferrer");
    }
  });
  _purify = purify;
  return _purify;
}

const STRICT_SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    "h1", "h2", "h3", "h4", "p", "ul", "ol", "li",
    "strong", "b", "em", "i", "u", "s", "del", "ins",
    "blockquote", "code", "pre", "br", "hr",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td",
    "a", "span", "div", "dl", "dt", "dd", "sup", "sub",
  ],
  ALLOWED_ATTR: ["href", "title", "target", "rel", "colspan", "rowspan", "scope"],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^https?:\/\//i,
  KEEP_CONTENT: true,
};

export async function sanitizeEmailHtml(html: string, opts: { strict?: boolean } = {}): Promise<string> {
  if (!html) return "";
  // Remove hidden subtrees (including unconditional <style> rules), non-content tags,
  // comments, and invisible Unicode before DOMPurify strips <style> blocks.
  const visibleHtml = stripHiddenHtml(html, { honorStylesheets: true });
  // DOMPurify with an explicit deny-list on top of its defaults. The defaults already
  // strip <script>, javascript: URLs, on*= handlers, and dangerous attributes. The
  // FORBID_TAGS below close audit gaps (NL-01): the prior regex sanitizer missed
  // <meta http-equiv=refresh>, <iframe>, <object>, <embed>, <form>, <link>, <base>,
  // <svg>/<math> with embedded handlers, and `javascript:`/`data:`/`cid:`/`file:`
  // schemes. The iframe sandbox in ArticleView is now also dropping
  // `allow-popups-to-escape-sandbox`.
  const purify = await getPurifier();
  const clean = purify.sanitize(visibleHtml, opts.strict ? STRICT_SANITIZE_CONFIG : {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      "iframe", "object", "embed", "form", "base", "meta", "link", "style", "svg", "math", "template", "noscript",
    ],
    FORBID_ATTR: ["formaction", "srcdoc", "background", "ping", "hidden", "aria-hidden"],
    ADD_ATTR: ["target", "rel"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|\/|#)/i,
    KEEP_CONTENT: true,
  });
  return stripInvisibleUnicode(clean);
}
