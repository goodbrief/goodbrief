import type { Definition, Field } from "../../types.js";

export const typedFields: Field[] = [
  { name: "key", type: "text", required: true, filterable: true }, { name: "title", type: "text", required: true, filterable: true },
  { name: "price", type: "money", currency: "EUR", filterable: true }, { name: "quantity", type: "number", filterable: true },
  { name: "listed", type: "date", filterable: true }, { name: "available", type: "boolean", filterable: true },
  { name: "category", type: "enum", values: ["lamp","desk"], filterable: true }, { name: "link", type: "url", filterable: true },
];
export const typedDefinition: Definition = {
  name: "Listings", schemaVersion: 1, kind: "newsletter", match: { senderDomain: "example.com" },
  fields: typedFields, extract: { json: { items: "$.cards[*]", columns: typedFields.map(f => ({
    field: f.name, path: f.name === "key" ? "$.resolved.listingId" : "$." + f.name,
  })) } },
  identity: { source: "resolved.listingId", scope: ["owner","source"] },
  observationKey: ["source","messageId","cardIndex"],
  network: { allowedOrigins: ["https://example.org"], pathPrefixes: ["/listings"] }, publish: { titleField: "title" },
};

export function card(key: string, price: number, title = "Lamp") {
  return { resolved: { listingId: key }, title, price, quantity: price / 2, available: true, listed: "2026-03-02",
    category: "lamp", link: "https://example.org/listings/lamp" };
}

export const issueDefinition: Definition = {
  schemaVersion: 1, name: "Workshop bulletin", kind: "newsletter", match: { senderDomain: "example.com" },
  fields: [{ name: "title", type: "text", required: true }, { name: "link", type: "url", required: true }],
  extract: { html: { items: "main > article", columns: [
    { field: "title", selector: "a" }, { field: "link", selector: "a", attribute: "href" },
  ] } },
  network: { allowedOrigins: ["https://example.com"], pathPrefixes: ["/listings"] },
  identity: { fields: ["link"] }, publish: { mode: "issue" },
  emptyResult: { when: "marker", marker: "There are no listings in this issue." },
};
