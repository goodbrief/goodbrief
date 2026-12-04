import { readFileSync } from "node:fs";
import { validateDefinition } from "../../validate.js";
import layouts from "../../examples/saved-search-alerts/layouts.definition.json" with { type: "json" };
import expected from "../../examples/saved-search-alerts/expected.json" with { type: "json" };
import classified from "../fixtures/classifieds/expected.json" with { type: "json" };
import snapshot from "../fixtures/snapshot/expected.json" with { type: "json" };
import { card, issueDefinition, typedDefinition } from "./newsletterFixtures.js";
import type { Definition } from "../../types.js";

export interface MailFixture {
  name: string; subject: string; from: string; html?: string; text?: string; date: string;
}
function fixture(path: string) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}
// The checked-in recording uses different synthetic origins from its definition.
function bindOrigins(text: string) {
  return text.replaceAll("https://click.example.com", layouts.network.allowedOrigins[0])
    .replaceAll("https://img.example.org", layouts.network.allowedOrigins[1]);
}
export const savedAlerts = Object.entries(expected).map(([name, { subject, items }], i) => ({
  name, subject, from: "fixture@" + layouts.match.senderDomain, date: new Date(Date.UTC(2040, 2, i + 1)).toISOString(),
  html: bindOrigins(fixture("../../examples/saved-search-alerts/fixtures/" + name + ".html")),
  items: items.map(({ title, hero, detailLink, link, priceLabel, specLine }) =>
    ({ title, hero: bindOrigins(hero), detailLink: bindOrigins(detailLink), link: bindOrigins(link), priceLabel, specLine })),
}));

// This corpus reuses the same hero for the same synthetic listing across messages.
// C4 can therefore exercise dated identities without resolving tracking links.
export const savedDefinition = validateDefinition({
  ...layouts, identity: { source: "hero", scope: ["owner", "source"] },
  observationKey: ["source", "messageId", "cardIndex"],
  fields: layouts.fields.map(f => f.name === "price" ? { ...f, filterable: true } : f),
  publish: { titleField: "title" },
  view: { ...layouts.view, listing: { version: 1, label: "Listings", card: { title: "title", price: "price" } } },
});

export const classifieds = (["issue", "empty"] as const).map((name, i) => ({
  name, subject: "Workshop bulletin", date: new Date(Date.UTC(2040, 1, i + 1)).toISOString(), from: "workshop@example.com",
  html: fixture("../fixtures/classifieds/" + name + ".html"), text: fixture("../fixtures/classifieds/" + name + ".txt"),
  expected: classified[name],
}));
export const typedAlert: MailFixture = {
  name: "typed", subject: "Listings", from: "workshop@example.com", date: "2040-03-01T00:00:00.000Z",
  text: JSON.stringify({ cards: [card("a", 40), card("a", 20), { title: "Pending", price: 5 }] }),
};

export const crawlDefinition: Definition = {
  schemaVersion: 1, name: "Workshop availability", kind: "crawler",
  match: { origin: "https://example.com", pathPrefix: "/availability" },
  network: { allowedOrigins: ["https://example.com"], pathPrefixes: ["/availability"] },
  fields: [{ name: "openPlaces", type: "integer", required: true }],
  extract: { html: { items: "dl", columns: [{ field: "openPlaces", selector: "dd" }] } },
  identity: { fields: ["openPlaces"] },
};
export const crawlFixture = { ...snapshot, html: fixture("../fixtures/snapshot/changed.html") };

// Recorded projections for the original field-identity issue and the C4
// source-identity case, including its unresolved third card.
export const mailCorpora = [
  { name: "saved alerts", definition: savedDefinition, mail: savedAlerts, off: "off", shadow: "shadow" },
  { name: "classifieds issues", definition: issueDefinition, off: "classifieds-off", shadow: "classifieds-shadow",
    mail: classifieds.map(f => ({ ...f, items: f.expected.publisherRecords.map(r =>
      ({ title: r.title, link: "https://example.com/listings/" + r.key })) })) },
  { name: "typed alerts", definition: typedDefinition, off: "typed-off", shadow: "typed-shadow",
    mail: [{ ...typedAlert, items: [
      { key: "a", title: "Lamp", price: { amount: 40, currency: "EUR" } },
      { key: "a", title: "Lamp", price: { amount: 20, currency: "EUR" } },
      { title: "Pending", price: { amount: 5, currency: "EUR" } },
    ] }] },
] as const;
