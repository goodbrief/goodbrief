import { inertDom } from "./inertDom.js";
import { previewText, truncatePreview, type VisibleTextOptions } from "./previewText.js";

const parseInert = (value: string) => inertDom().fragment(value);

// fragment() reuses jsdom's inert document: no per-item window or resource loads.
export function htmlPreview(html: string, maxLen = 200, encodedHtml = false): string {
  return truncatePreview(previewText(html, parseInert, { encodedHtml }), maxLen);
}

export function newsletterPreview(html: string, maxLen = 200): string {
  return truncatePreview(previewText(html, parseInert, { emailPreheader: true }), maxLen);
}

/** Extract visible text from untrusted HTML for model input and plain-text consumers.
 * Drops hidden elements, non-content tags, comments, and invisible Unicode. */
export function htmlToVisibleText(html: string, options: VisibleTextOptions & { maxLen?: number } = {}): string {
  const { maxLen, ...visibleOptions } = options;
  const text = previewText(html, parseInert, visibleOptions);
  return maxLen !== undefined && Number.isFinite(maxLen) ? truncatePreview(text, maxLen) : text;
}
