import { expect, it } from "vitest";
import { computeListingView } from "./listing/compute.js";
import alert from "./examples/listing-alert.definition.json" with { type: "json" };
import { runDefinitionPreview } from "./preview.js";
import type { PreviewInput } from "./types.js";
import { validateDefinition } from "./validate.js";

const mail = { kind: "newsletter" as const, sender: "alerts@" + alert.match.senderDomain, subject: "0 listings" };
const card = "<article><h2>Sample</h2><a href='https://example.org/go/1'>Details</a></article>";
function preview(subject: string, body?: string, links = false) {
  const expectedCount = { ...alert.extract.expectedCount, zeroIsFailure: links ? "whenLinksPresent" : "whenExpected" };
  return runDefinitionPreview({ ...alert, extract: { ...alert.extract, expectedCount } }, { ...mail, subject, body });
}

it("keeps real empty bulletins, warns on a partial match and retries a promised zero", () => {
  expect(preview("0 listings", "<main>No listings today</main>")).toMatchObject({ outcome: "matchedEmpty", warnings: [] });
  expect(preview("2 listings", card)).toMatchObject({ outcome: "matched", warnings: ["Expected 2 cards, recognized 1"] });
  expect(runDefinitionPreview(alert, { ...mail, subject: "2 listings" }).outcome).toBe("unexpectedZero");
  for (const body of ["", "<p>No listings today</p>", "<article></article>"]) {
    expect(preview("\u20032 listings", body).outcome).toBe("unexpectedZero");
  }
  expect(preview("999999999999 listings", "<p>No listings today</p>")).toMatchObject({
    outcome: "matchedEmpty", warnings: ["Invalid expected card count"],
  });
});

it("only counts eligible sanitized HTML anchors as link evidence", () => {
  for (const href of ["https://example.org/going", "https://example.org:444/go", "https://example.org.invalid/go",
    "javascript:void(0)", "https://example.org/go/" + "a".repeat(4096)]) {
    expect(preview("Bulletin", "<p>No listings today</p><a href='" + href + "'>More</a>", true).outcome).toBe("matchedEmpty");
  }
  const fake = '<!-- <a href="https://example.org/go"> --> <script>ignored</script><img src="https://example.org/go">';
  expect(preview("0 listings", "<p>No listings today</p>" + fake, true).outcome).toBe("matchedEmpty");
  expect(preview("Bulletin", "<a href='https://example.org/go/1'>Details</a>", true).outcome).toBe("unexpectedZero");
  expect(preview("1 listing", card.replace("<h2>Sample</h2>", ""), true).outcome).toBe("unexpectedZero");
  expect(preview("1 listing", "x".repeat(131073)).warnings).toEqual(["Invalid or oversized preview input"]);
});

it("rejects unknown failure rules and leaves earlier pins warning-only", () => {
  const expectedCount = { ...alert.extract.expectedCount };
  delete expectedCount.zeroIsFailure;
  const def = { ...alert, extract: { ...alert.extract, expectedCount } };
  expect(runDefinitionPreview(def, { ...mail, subject: "2 listings", body: "No listings today" }))
    .toMatchObject({ outcome: "matchedEmpty", warnings: ["Expected 2 cards, recognized 0"] });
  expect(() => validateDefinition({ ...alert, extract: { ...alert.extract, expectedCount: { ...expectedCount, zeroIsFailure: "anything" } } })).toThrow();
});

// Rejected rows still count as recognized boundaries, but cannot satisfy a promised listing.
it("warns when all boundaries match and only some rows survive field checks", () => {
  expect(preview("2 listings", card + "<article></article>")).toMatchObject({
    outcome: "matched", warnings: ["Expected 2 cards, accepted 1"],
  });
});

it("projects typed address parts, labelled quantities, money and transaction filters from one card", () => {
  const def = validateDefinition(alert);
  const listing = (price: string, address: string) => card.replace("</article>", `
    <a class="address">${address}</a><span class="rooms">3½ Zi.</span><b class="area">85 qm</b>
    <b class="price">${price}</b></article>`);
  const result = preview("2 RENTAL or purchase offers", listing("CHF 1'250'000.–", "Example Lane 2<br/>0123 Côte des Pins") +
    listing("On request", "0456 Côte des Pins"));
  expect(result.warnings).toEqual([]);
  const [first, second] = result.items;
  expect(first).toMatchObject({ street: "Example Lane 2", postcode: "0123", city: "Côte des Pins",
    address: "Example Lane 2\n0123 Côte des Pins", price: { amount: 1250000, currency: "CHF" }, rooms: 3.5, area: 85, transaction: "buy" });
  expect(second).not.toHaveProperty("street");
  expect(second).not.toHaveProperty("priceAmount");
  const deps = { now: 0, timeZone: "UTC", fields: def.fields, network: def.network };
  const view = (filters = {}) => computeListingView(def.view.listing, result.items, { filters }, deps);
  expect(view().cards.map(c => c.price)).toEqual(["CHF 1’250’000", "On request"]);
  expect(view({ price: { min: 0 }, area: { min: 80 }, rooms: { max: 3.5 }, city: "CÔTE", transaction: "buy" }).total).toBe(1);
  expect(view({ transaction: "rent" }).total).toBe(0);
});

it("recognizes only declared envelope or visible body markers and preserves unknown outcomes", () => {
  for (const [subject, body] of [["Account update", ""], ["Digest", "<p>Monthly <b>editorial</b> bulletin</p>"]])
    expect(preview(subject, body)).toMatchObject({ outcome: "notApplicable", warnings: [], items: [] });
  for (const body of ["<p>Other bulletin</p>", "<a title='Monthly editorial bulletin'>News</a>",
    "<script>Monthly editorial bulletin</script>"])
    expect(preview("Digest", body).outcome).toBe("unrecognizedTemplate");
  for (const notApplicable of [{}, { body: ["  "] }, { subject: Array(9).fill("mark") }, { body: ["x".repeat(129)] }])
    expect(() => validateDefinition({ ...alert, notApplicable })).toThrow();
});

it("allows a marked alternative subject within the same sender boundary", () => {
  const def = { ...alert, match: { ...alert.match, subjectContains: "listings" } };
  const input = { ...mail, subject: "Account update", body: "" };
  expect(runDefinitionPreview(def, input).outcome).toBe("notApplicable");
  expect(runDefinitionPreview(def, { ...input, sender: "digest@other.example.com" }).outcome).toBeUndefined();
});

it("keeps traversal in the wrapper itself outside the extraction policy", () => {
  const outside = card.replace("https://example.org/go/1", "https://example.org/CL0/%2e%2e/outside");
  expect(preview("1 listing", outside)).toMatchObject({ items: [], outcome: "unexpectedZero" });
});

it("validates each embedded endpoint and each canonical template before parsing mail", () => {
  const params = alert.resolveLinks.params;
  for (const change of [
    { canonical: { ...params.canonical, path: "/buy/{id}" } },
    { canonical: { ...params.canonical, paths: ["/buy/{id}", "/rent/{id}/{id}"] } },
    { canonical: { ...params.canonical, paths: Array(9).fill("/buy/{id}") } },
    { embeddedDestination: { origin: "https://elsewhere.example.org", pathPrefix: "/CL0/" } },
    { embeddedDestination: { origin: "https://example.org", pathPrefix: "/CL0" } },
  ]) expect(() => validateDefinition({ ...alert, resolveLinks: { helper: "resolveRedirects", params: { ...params, ...change } } })).toThrow();
});

it("rejects missing and non-data inputs before inspecting an outcome marker", () => {
  const getter = Object.defineProperty({} as PreviewInput, "kind", { get() { throw new Error("unexpected getter"); } });
  for (const input of [null, undefined, getter]) {
    expect(runDefinitionPreview(alert, input)).toMatchObject({ items: [], warnings: ["Invalid or oversized preview input"] });
  }
});

it("distinguishes an unknown template even when markers are the only outcome rule", () => {
  const { publish: _publish, emptyResult: _empty, ...base } = alert;
  const def = { ...base, extract: { html: alert.extract.html } };
  expect(runDefinitionPreview(def, { ...mail, subject: "Digest", body: "<p>Unknown</p>" }).outcome).toBe("unrecognizedTemplate");
});
