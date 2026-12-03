import { inertDom } from "./inertDom.js";
import { previewText, truncatePreview } from "./previewText.js";

// fragment() reuses jsdom's inert document: no per-item window or resource loads.
export function htmlPreview(html: string, maxLen = 200, encodedHtml = false): string {
  return truncatePreview(previewText(html, (value) => inertDom().fragment(value), { encodedHtml }), maxLen);
}

export function newsletterPreview(html: string, maxLen = 200): string {
  return truncatePreview(previewText(html, (value) => inertDom().fragment(value), { emailPreheader: true }), maxLen);
}
