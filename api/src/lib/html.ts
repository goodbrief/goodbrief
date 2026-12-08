// Tiny HTML-escape + URL safety helpers used by server-side HTML assembly
// (digest emails, structured cards, etc.). Audit findings NL-02 / NL-03.
//
// These are INTENDED for embedding caller-provided strings into HTML attribute
// or text positions. Do NOT use for full-document sanitization — use DOMPurify
// or jsdom-backed sanitizers for that.

export function escapeHtml(s: unknown): string {
  if (s == null) return "";
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Returns the URL if it's a syntactically-valid http(s) URL; otherwise null.
 *  Use BEFORE interpolating user/AI-supplied URLs into href/src attributes —
 *  blocks `javascript:`, `data:`, `cid:`, `file:`, and malformed strings that
 *  could break out of the attribute (audit NL-02). */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

export interface EmailMarkdownOptions {
  /** Optional inline citation transform for `[[N]]` markers (digest emails). */
  renderCitation?: (refNum: string) => string;
}

const MARKDOWN_LINK_RE =
  /!\[([^\]]*)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)|\[([^\]]+)\]\(([^()\n]*(?:\([^()\n]*\)[^()\n]*)*)\)/g;

function formatEmailEmphasis(raw: string, options: EmailMarkdownOptions): string {
  let out = escapeHtml(raw)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>");
  if (options.renderCitation) {
    out = out.replace(/\[\[(\d+)\]\]/g, (_match, n: string) => options.renderCitation!(n));
  }
  return out;
}

/** Format inline markdown-lite (`**bold**`, `*italic*`, `[label](url)`, optional `[[N]]`)
 *  for HTML emails. Escapes raw HTML first so raw tags, attributes and HTML links render
 *  as inert text. Markdown links render only for validated http(s) URLs; non-http(s) links
 *  and markdown images are dropped to their escaped label text. */
export function renderEmailMarkdownInline(
  text: string,
  options: EmailMarkdownOptions = {},
): string {
  const clean = String(text ?? "").replace(/\0/g, "");
  const tokens: string[] = [];
  const withPlaceholders = clean.replace(
    MARKDOWN_LINK_RE,
    (_full, imgAlt: string | undefined, imgUrl: string | undefined, linkLabel: string | undefined, linkUrl: string | undefined) => {
      let replacement: string;
      if (imgUrl !== undefined) {
        replacement = formatEmailEmphasis(imgAlt ?? "", options);
      } else {
        const label = formatEmailEmphasis(linkLabel ?? "", options);
        const rawUrl = (linkUrl ?? "").trim();
        const safeUrl = rawUrl && !/\s/.test(rawUrl) ? safeExternalUrl(rawUrl) : null;
        replacement = safeUrl
          ? `<a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer" style="color:#0066cc">${label}</a>`
          : label;
      }
      const id = tokens.length;
      tokens.push(replacement);
      return `\0L${id}\0`;
    },
  );
  return formatEmailEmphasis(withPlaceholders, options).replace(
    /\0L(\d+)\0/g,
    (_m, idx: string) => tokens[Number(idx)] ?? "",
  );
}

/** True when a trimmed line is rendered as an email heading (`#..####` or a standalone `**bold**` heading). */
export function isEmailMarkdownHeading(line: string): boolean {
  const trimmed = line.trim();
  if (/^#{1,4}\s+\S/.test(trimmed)) return true;
  return (
    trimmed.startsWith("**") &&
    trimmed.endsWith("**") &&
    trimmed.length > 4 &&
    !trimmed.slice(2, -2).includes("**")
  );
}

/** Render a single markdown-lite line into escaped email HTML (headings, bullets, paragraphs). */
export function renderEmailMarkdownLine(
  line: string,
  options: EmailMarkdownOptions & { trailingHtml?: string } = {},
): string {
  const trimmed = line.trim();
  if (!trimmed) return "";

  const h1 = trimmed.match(/^#\s+(.+)$/);
  if (h1) {
    return `<h2 style="font-size:16px;font-weight:700;margin:16px 0 6px">${renderEmailMarkdownInline(h1[1], options)}</h2>`;
  }
  const heading = trimmed.match(/^#{2,4}\s+(.+)$/);
  if (heading) {
    return `<h3 style="font-size:14px;font-weight:700;margin:16px 0 6px">${renderEmailMarkdownInline(heading[1], options)}</h3>`;
  }
  if (isEmailMarkdownHeading(trimmed)) {
    return `<h3 style="font-size:15px;font-weight:700;margin:20px 0 4px">${renderEmailMarkdownInline(trimmed, options)}</h3>`;
  }

  const trailing = options.trailingHtml || "";
  const bullet = trimmed.match(/^(?:[-*]\s+|[•●▪‣◦·]\s*)(\S.*)$/);
  if (bullet) {
    return `<div style="margin:0 0 6px;padding-left:1.5em;text-indent:-1.5em">${renderEmailMarkdownInline(bullet[1], options)}</div>${trailing}`;
  }
  return `<p style="margin:0 0 8px">${renderEmailMarkdownInline(trimmed, options)}${trailing}</p>`;
}

/** Render multi-line markdown-lite text into escaped email HTML. */
export function renderEmailMarkdown(
  markdown: string,
  options: EmailMarkdownOptions = {},
): string {
  return String(markdown ?? "")
    .split(/\r?\n/)
    .map((line) => renderEmailMarkdownLine(line, options))
    .filter(Boolean)
    .join("\n");
}
