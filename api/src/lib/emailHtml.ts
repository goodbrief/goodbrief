// Lazy-init: requiring jsdom + dompurify upfront wakes ~30 MB on cold start; this path
// only runs on inbound newsletter ingest.
let _purify: { sanitize: (html: string, opts: Record<string, unknown>) => string } | null = null;
async function getPurifier() {
  if (_purify) return _purify;
  const [{ JSDOM }, mod] = await Promise.all([import("jsdom"), import("dompurify")]);
  const window = new JSDOM("").window;
  const DOMPurify = mod.default || (mod as unknown as typeof mod.default);
  _purify = DOMPurify(window as unknown as Parameters<typeof DOMPurify>[0]);
  return _purify!;
}

export async function sanitizeEmailHtml(html: string): Promise<string> {
  // DOMPurify with an explicit deny-list on top of its defaults. The defaults already
  // strip <script>, javascript: URLs, on*= handlers, and dangerous attributes. The
  // FORBID_TAGS below close audit gaps (NL-01): the prior regex sanitizer missed
  // <meta http-equiv=refresh>, <iframe>, <object>, <embed>, <form>, <link>, <base>,
  // <svg>/<math> with embedded handlers, and `javascript:`/`data:`/`cid:`/`file:`
  // schemes. The iframe sandbox in ArticleView is now also dropping
  // `allow-popups-to-escape-sandbox`.
  const purify = await getPurifier();
  let clean = purify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["iframe", "object", "embed", "form", "base", "meta", "link", "style", "svg", "math"],
    FORBID_ATTR: ["formaction", "srcdoc", "background", "ping"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto):|\/|#)/i,
    KEEP_CONTENT: true,
  });
  // Force every surviving anchor to open externally with the safe rel set.
  clean = clean.replace(/<a\s/gi, '<a target="_blank" rel="noopener noreferrer" ');
  return clean;
}
