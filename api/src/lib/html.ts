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
