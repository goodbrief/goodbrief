import type { Pool } from "pg";
import alert from "../../examples/listing-alert.definition.json" with { type: "json" };
import type { ListingDefinition, Measure } from "../../listing/types.js";
import { validateDefinition } from "../../validate.js";
import { seedListingBinding } from "./listingReaderFixture.js";

const count: Measure = { label: "Listings", step: { helper: "count", params: {} } };
const median = (label: string, field: string, display?: Measure["display"]): Measure => ({
  label, ...(display && { display }), positiveOnly: true, step: { helper: "median", params: { field, variant: "upper" } },
});
const unit = median("Median price/m²", "unitPrice", { prefix: "CHF" });
const price = median("Median price", "priceAmount", { prefix: "CHF", compact: true });
const table = ["8700 Küsnacht", ...Array.from({ length: 21 }, (_, i) => (8710+i) + " Sample Town " + (i+1)), "8942 Oberrieden"].map(to => ({ from: to.split(" ")[0], to }));
const listing: ListingDefinition = {
  ...(alert.view.listing as ListingDefinition), population: "observations", dedupBeforeFilters: true,
  card: { title: "address", price: "price", image: "photo", link: "detailLink", badges: ["roomsLabel", "areaLabel"] },
  dedup: { label: "Unique", defaultEnabled: true, step: { helper: "dedupByFields", params: {
    fields: ["address", "city", "priceAmount", "area", "rooms"], dateField: "listed", keep: "earliest", order: "dateDesc",
  } } },
  filters: [...(alert.view.listing as ListingDefinition).filters,
    { kind: "enum", name: "postcode", label: "Locality", minimumOptions: 10, chips: { helper: "mapLabel", params: { field: "postcode", table } },
      step: { helper: "groupByField", params: { field: "postcode" } } },
    { kind: "timeWindow", name: "period", label: "Period", step: { helper: "inTimeWindow", params: { dateField: "listed", window: "all" } } }],
  searchFields: ["address", "city"], statistics: {
    ratios: [{ name: "unitPrice", numerator: "priceAmount", denominator: "area", decimals: 0 },
      { name: "rawUnit", numerator: "priceAmount", denominator: "area" }, { name: "nonzero", numerator: "priceAmount", denominator: "priceAmount" }],
    eligibility: [{ field: "transaction", equals: "buy" }, { field: "priceAmount", min: 500000, ignoreZero: true },
      { field: "rooms", max: 12 }, { field: "area", max: 500 }, { field: "rawUnit", min: 3000 }],
    blocks: [
      { kind: "summary", headline: true, label: unit.label, sampleField: "unitPrice", measures: [unit,
        { label: "Minimum", step: { helper: "min", params: { field: "unitPrice" } } },
        { label: "Maximum", step: { helper: "max", params: { field: "unitPrice" } } }] },
      ...[[price, count], [median("Median area", "area", { suffix: "m²" })], [median("Median rooms", "rooms")]].map(measures =>
        ({ kind: "summary" as const, headline: true, label: measures[0].label, measures })),
      { kind: "timeSeries", label: "Price/m² over time", sampleField: "unitPrice", comparisonFilter: "postcode",
        referenceHeadline: unit.label, hideWhenInsufficient: true, minPoints: 2, measure: { helper: "median", params: { field: "unitPrice", variant: "upper" } },
        group: { helper: "groupByPeriod", params: { dateField: "listed", period: "month", dropFirst: true, format: "YY-MM" } } },
      { kind: "histogram", label: "Price distribution", sampleField: "nonzero", bins: { helper: "histogram", params: { field: "priceAmount", niceSteps: [50000,100000,200000,250000,500000,1000000] } },
        sizing: { low: 0.05, high: 0.95, target: 30, increment: 100000, overflow: 10000000, minSample: 5, minBins: 3 } },
      { kind: "yearly", label: "Year-over-year trends", dateField: "listed", sampleField: "unitPrice", minSample: 10, minYears: 2,
        hideWhenInsufficient: true, measures: [count, price, { ...unit, label: "Median /m²" }] },
    ],
  },
};

export function housingHistory(size: number) {
  return Array.from({ length: size }, (_, i) => {
    const k = i % Math.ceil(size * 0.91), town = table[k % table.length];
    const amount = k % 197 === 0 ? undefined : k % 73 === 0 ? 220000 : k % 193 === 0 ? 12500000 : 750000 + (k * 3719 % 3100000);
    const area = k % 67 === 0 ? undefined : k % 127 === 0 ? 560 : 55 + k % 145;
    const rooms = k % 139 === 0 ? undefined : k % 149 === 0 ? 16 : 2.5 + k % 6;
    const date = new Date(Date.UTC(2022, i % 59, 1 + i % 28, 12)).toISOString();
    return { date, address: 'Example Lane ' + (k + 1), city: town.to.slice(5), postcode: town.from,
      priceAmount: amount, area, rooms, transaction: i % 8 === 0 ? "rent" : "buy" };
  });
}

export async function seedHousingBrowser(pool: Pool, records = housingHistory(9000)) {
  const def = validateDefinition({ ...alert, fields: [...alert.fields, { name: "photo", type: "url" }, { name: "listed", type: "date" }],
    extract: { ...alert.extract, html: { ...alert.extract.html, columns: [...alert.extract.html.columns,
      { field: "photo", selector: "img", attribute: "src" }, { field: "listed", selector: "time" }] } }, view: { listing } });
  const pin = await seedListingBinding(pool, def);
  await pool.query("UPDATE feed_adapter_bindings SET publish_mode='issue' WHERE id=$1", [pin.binding]);
  const data = records.map(({ date, ...fields }, i) => ({ date, fields: { ...fields,
    price: fields.priceAmount == null ? undefined : { amount: fields.priceAmount, currency: "CHF" },
    roomsLabel: fields.rooms && fields.rooms + " Zimmer", areaLabel: fields.area && fields.area + " m²",
    photo: "https://example.com/listing/image/" + i, $canonicalUrl: "https://example.com/buy/" + i } }));
  await pool.query(`WITH sample AS MATERIALIZED (SELECT lpad(to_hex(i),64,'0') AS key,lpad(md5(v->'fields'->>'address'),64,'0') AS identity,(v->>'date')::timestamptz AS stamp,v->'fields' AS fields
    FROM jsonb_array_elements($5) WITH ORDINALITY d(v,i)), heads AS (
    INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,observed_at,fields)
    SELECT DISTINCT ON (identity) $1,$2,$3,identity,stamp,fields FROM sample ORDER BY identity,stamp DESC,key DESC RETURNING id,identity_key,observed_at)
    INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,card_index,identity_key,observed_at,fields,current_record_id,copied)
    SELECT $1,$3,$4,key,'fixture/'||key,0,identity,stamp,fields,CASE WHEN stamp=observed_at THEN id END,true FROM sample JOIN heads ON identity_key=identity`,
    [pin.owner, pin.feed, pin.binding, pin.version, JSON.stringify(data)]);
  return pin;
}
