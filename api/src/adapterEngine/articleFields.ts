import { escapeHtml } from "../lib/html.js";
import { allowedUrl, normalizeNetwork } from "./network.js";
import type { RecordFields } from "./recordValues.js";
import type { Definition } from "./types.js";
import { containsPolicyUrl } from "./urls.js";

export function renderArticleItem(definition: Definition, fields: RecordFields) {
  let title = definition.name;
  const content = [];
  if (definition.network && typeof fields.$canonicalUrl === "string") {
    const canonical = allowedUrl(normalizeNetwork(definition.network), fields.$canonicalUrl);
    if (canonical) content.push(`<dt>Listing</dt><dd><a href="${escapeHtml(canonical.href)}" rel="noopener noreferrer">View listing</a></dd>`);
  }
  // All stored url/urlList values have passed this pin's network policy. This
  // includes both possible resolveLinks inputs and older pins without display.
  for (const field of definition.fields) {
    if (field.display === false || field.type === "url" || field.type === "urlList" || !Object.hasOwn(fields, field.name)) continue;
    const value = fields[field.name];
    const text = typeof value === "object" ? JSON.stringify(value) : value;
    if (definition.network && containsPolicyUrl(text, definition.network)) continue;
    if (field.name === definition.publish?.titleField) title = String(value);
    content.push(`<dt>${escapeHtml(field.name)}</dt><dd>${escapeHtml(text)}</dd>`);
  }
  return { title: title.slice(0, 512), content: `<dl>${content.join("")}</dl>` };
}
