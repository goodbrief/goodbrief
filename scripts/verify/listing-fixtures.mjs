// Run in Node with the API's tsx loader. Only display data goes to the browser.
import { readFileSync } from "node:fs";
import { computeListingView, runDefinitionPreview, validateDefinition } from "../../api/src/adapterEngine/index.ts";

export { computeListingView };
const engine = new URL("../../api/src/adapterEngine/", import.meta.url);
const read = path => readFileSync(new URL(path, engine), "utf8");
const json = path => JSON.parse(read(path));
const alerts = "examples/saved-search-alerts/";
const classifieds = "testing/fixtures/classifieds/";
const group = { helper: "groupByPeriod", params: { dateField: "observedAt", period: "month" } };
const median = { helper: "median", params: { field: "priceAmount", variant: "mean" } };
const measures = [{ label: "Listings", step: { helper: "count", params: {} } }, { label: "Median EUR", step: median }];
const listing = {
  version: 1, label: "Saved search listings", icon: "grid",
  card: { title: "title", subtitle: "specLine", price: "price", badges: ["fuel", "registration", "priceLabel", "emissionClassShort"], link: "detailLink", image: "hero" },
  filters: [
    { name: "fuel", label: "Fuel", kind: "enum", step: { helper: "groupByField", params: { field: "fuel" } } },
    { name: "price", label: "Price (EUR)", kind: "range", step: { helper: "plausibleRange", params: { field: "priceAmount" } } },
    { name: "title", label: "Title contains", kind: "contains", step: { helper: "normalizeText", params: { field: "title" } } },
    { name: "dates", label: "Observed", kind: "timeWindow", step: { helper: "inTimeWindow", params: { dateField: "observedAt", window: "all" } } },
  ],
  dedup: { label: "Latest observation", step: { helper: "dedupByFields", params: { fields: ["hero"], dateField: "observedAt", keep: "latest", order: "input" } } },
  statistics: [
    { kind: "summary", label: "Price summary", measures },
    { kind: "groupedTable", label: "Prices by fuel", group: { helper: "groupByField", params: { field: "fuel" } }, measures },
    { kind: "timeSeries", label: "Monthly median (EUR)", group, measure: median },
    { kind: "histogram", label: "Prices in EUR 10,000 bands", bins: { helper: "histogram", params: { field: "priceAmount", bucketSize: 10000 } } },
    { kind: "trend", label: "Median price trend", group, measure: median, direction: { helper: "trendDirection", params: {} } },
  ],
};

export function fixtures(check) {
  const definition = json(alerts + "layouts.definition.json");
  // This reader offers a closed fuel filter over the two recorded labels.
  Object.assign(definition.fields.find(f => f.name === "fuel"), { type: "enum", values: ["Diesel", "Elektro"] });
  definition.view.listing = listing;
  validateDefinition(definition);
  const [click, images] = definition.network.allowedOrigins;
  const bind = text => text.replaceAll("https://click.example.com", click).replaceAll("https://img.example.org", images);
  const dates = { "daily-1": "2040-01-06", "weekly": "2040-02-07", "daily-2": "2040-05-08", "top-vehicle": "2040-06-09", empty: "2040-06-10" };
  const deps = { now: Date.parse("2040-07-01"), timeZone: "UTC", fields: definition.fields, network: definition.network };
  const records = [];
  const goldenCards = [];
  const expected = json(alerts + "expected.json");
  for (const [name, { subject, items }] of Object.entries(expected)) {
    const receivedAt = dates[name] + "T12:00:00Z";
    const run = runDefinitionPreview(definition, { kind: "newsletter", sender: "fixture@" + definition.match.senderDomain,
      body: bind(read(alerts + "fixtures/" + name + ".html")), subject, receivedAt });
    check([run.items.length, run.outcome, run.warnings, run.rejected], [items.length, items.length ? "matched" : "matchedEmpty", [], []], name);
    run.items.forEach((row, i) => {
      const golden = items[i];
      const [, month, year] = golden.specLine.match(/(\d\d)\/(\d{4})/);
      const amount = Number(golden.priceLabel.split("€")[0].trim().replaceAll(".", ""));
      const fuel = golden.fuel ?? golden.specLine.split(", ").at(-1);
      check([row.title, row.priceLabel, row.price, row.priceAmount, row.registration, row.fuel, row.specLine, row.hero, row.detailLink, row.observedAt],
        [golden.title, golden.priceLabel, { amount, currency: "EUR" }, amount, year + "-" + month, fuel, golden.specLine, bind(golden.hero), bind(golden.detailLink), receivedAt], name + " card " + i);
      goldenCards.push({ title: golden.title, subtitle: golden.specLine, price: amount.toLocaleString("de-DE") + " EUR",
        badges: [fuel, year + "-" + month, golden.priceLabel, golden.emissionClassShort].filter(Boolean), image: bind(golden.hero), link: bind(golden.detailLink) });
      const { title, priceLabel, price, registration, specLine, hero, detailLink, observedAt, priceAmount, emissionClassShort } = row;
      records.push({ title, priceLabel, price, registration, fuel: row.fuel, specLine, hero, detailLink, observedAt, priceAmount,
        ...(emissionClassShort && { emissionClassShort }) });
    });
  }

  check(computeListingView(listing, records, {}, deps).cards, goldenCards, "reader projection against saved-search golden cards");

  const classifiedDef = json("examples/classifieds.definition.json");
  const classifiedView = { version: 1, label: "Workshop classifieds", card: { title: "title", badges: ["key"] } };
  classifiedDef.view.listing = classifiedView;
  validateDefinition(classifiedDef);
  const extract = body => runDefinitionPreview(classifiedDef, { kind: "newsletter", sender: "fixture@example.com", subject: "Workshop", body }).items;
  const golden = json(classifieds + "expected.json");
  const issue = extract(read(classifieds + "issue.txt"));
  check(issue.map(row => ({ ...row })), golden.issue.publisherRecords, "public classifieds");
  check(extract(read(classifieds + "empty.txt")), golden.empty.publisherRecords, "empty classifieds");
  const filler = Array.from({ length: 50 }, (_, i) => `Workshop lot ${i + 1} | https://example.com/listings/lot-${i + 1}`);
  const lots = extract(filler.join("\n"));
  check(lots.length, 50, "one full page");
  const hostile = [
    { ...records[0], title: "<em>Workshop listing</em>", specLine: records[0].detailLink, detailLink: "javascript:void(0)", hero: "http://example.org/image" },
    { ...records[1], title: "Long listing " + "abcdefghij".repeat(21), priceLabel: "x".repeat(120),
      detailLink: "http://example.com/listing", hero: "javascript:void(0)" },
  ];
  check(computeListingView(listing, hostile, {}, deps).cards[0].subtitle, "", "transport URL in a card caption");
  const housing = validateDefinition(json("examples/listing-alert.definition.json"));
  const housingRows = ["On request", "CHF 1’250.–"].flatMap((price, i) => {
    const tracker = "https://example.org/CL0/" + encodeURIComponent("https://example.com/rent/" + i) + "/1/example";
    const body = `<article><h2>Sample flat ${i + 1}</h2><a href="${tracker}">Details</a>
      <span class="address">0123 Example Town</span><span class="rooms">3½ Zi.</span><span class="area">85 m²</span>
      <span class="price">${price}</span></article>`;
    return runDefinitionPreview(housing, { kind: "newsletter", sender: "alerts@" + housing.match.senderDomain,
      subject: "1 rental listing", body }).items;
  });
  return {
    housing: { viewDefinition: housing.view.listing, records: housingRows, deps: { ...deps, fields: housing.fields, network: housing.network } },
    alerts: { viewDefinition: listing, records, deps },
    hostile: { viewDefinition: listing, records: hostile, deps },
    classifieds: { viewDefinition: classifiedView, records: [...lots, ...issue], deps },
  };
}
