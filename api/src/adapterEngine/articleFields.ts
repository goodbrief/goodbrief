import { escapeHtml } from "../lib/html.js";
import { displayMoney } from "./money.js";
import { allowedUrl, normalizeNetwork } from "./network.js";
import type { RecordFields } from "./recordValues.js";
import type { Definition } from "./types.js";
import { containsPolicyUrl } from "./urls.js";

export function renderArticleItem(definition: Definition, fields: RecordFields, mode: "all" | "card" | "pending" = "all") {
  let title = definition.name;
  const content = [];
  const card = definition.view?.listing?.card;
  const display = mode === "all" ? null : new Set(card ? [card.title, card.subtitle, card.price, ...(card.badges ?? [])]
    : definition.view?.fields ?? [definition.publish?.titleField ?? "title"]);
  if (mode === "pending") content.push("<dt>Status</dt><dd>Pending</dd>");
  else if (definition.network && typeof fields.$canonicalUrl === "string") {
    const canonical = allowedUrl(normalizeNetwork(definition.network), fields.$canonicalUrl);
    if (canonical) content.push(`<dt>Listing</dt><dd><a href="${escapeHtml(canonical.href)}" rel="noopener noreferrer">View listing</a></dd>`);
  }
  // All stored url/urlList values have passed this pin's network policy. This
  // includes both possible resolveLinks inputs and older pins without display.
  for (const field of definition.fields) {
    if (field.display === false || field.type === "url" || field.type === "urlList" || !Object.hasOwn(fields, field.name)) continue;
    const value = fields[field.name];
    if (display && (!display.has(field.name) || Array.isArray(value))) continue;
    const text = display && typeof value === "object" && !Array.isArray(value) ? displayMoney(value)
      : typeof value === "object" ? JSON.stringify(value) : value;
    if (display && String(text).includes("//") || definition.network && containsPolicyUrl(text, definition.network)) continue;
    if (field.name === definition.publish?.titleField) title = String(value);
    content.push(`<dt>${escapeHtml(field.name)}</dt><dd>${escapeHtml(text)}</dd>`);
  }
  return { title: title.slice(0, 512), content: `<dl>${content.join("")}</dl>` };
}
