import type { Pool } from "pg";
import alert from "../../examples/listing-alert.definition.json" with { type: "json" };
import type { Measure, PeriodStep } from "../../listing/types.js";
import { validateDefinition } from "../../validate.js";
import { seedListingBinding } from "./listingReaderFixture.js";

export async function seedHousingBrowser(pool: Pool) {
  const listing = alert.view.listing;
  const count: Measure = { label: "Listings", step: { helper: "count", params: {} } };
  const median = (label: string, field: string): Measure => ({
    label, step: { helper: "median", params: { field, variant: "upper" } },
  });
  const price = median("Median CHF", "price"), unit = median("Median CHF/m²", "unitPrice");
  const group: PeriodStep = { helper: "groupByPeriod", params: { dateField: "listed", period: "month" } };
  const def = validateDefinition({ ...alert, fields: [...alert.fields, { name: "photo", type: "url" }, { name: "listed", type: "date" }],
    extract: { ...alert.extract, html: { ...alert.extract.html, columns: [...alert.extract.html.columns,
      { field: "photo", selector: "img", attribute: "src" }, { field: "listed", selector: "time" }] } },
    view: { listing: { ...listing, card: { ...listing.card, image: "photo" }, searchFields: ["title", "address"],
      filters: [{ name: "postcode", label: "Postcode", kind: "enum", step: { helper: "groupByField", params: { field: "postcode" } } },
        ...listing.filters],
      statistics: {
        ratios: [{ name: "unitPrice", numerator: "price", denominator: "area", decimals: 0 }],
        blocks: [
          { kind: "summary", label: "Market overview", measures: [count, price, median("Median m²", "area"), unit] },
          { kind: "groupedTable", label: "Price by postcode", group: { helper: "groupByField", params: { field: "postcode" } },
            measures: [count, unit], chartMeasure: 1, selectFilter: "postcode" },
          { kind: "timeSeries", label: "Monthly CHF/m²", group, measure: unit.step, comparisonFilter: "postcode" },
          { kind: "trend", label: "Monthly direction", group, measure: unit.step, direction: { helper: "trendDirection", params: {} } },
          { kind: "histogram", label: "Price distribution (CHF)", bins: { helper: "histogram", params: { field: "priceAmount", bucketSize: 250000 } } },
          { kind: "yearly", label: "Yearly prices", dateField: "listed", minSample: 10, minYears: 2, measures: [count, price, unit] },
        ],
      },
    } },
  });
  const pin = await seedListingBinding(pool, def);
  const records = Array.from({ length: 60 }, (_, i) => {
    const amount = 825000 + i * 25000, area = 97 + i, postcode = ["0101", "0202", "0303"][i % 3];
    const price = i === 0 ? { amount, currency: "CHF", qualifier: "asking" } : { amount, currency: "CHF" };
    const title = ["Courtyard apartment", "Terrace house", "Garden flat"][i % 3] + " " + (i + 1);
    return {
      title, address: `Example Lane ${i + 1}, ${postcode} Example Town`, postcode, city: "Example Town", transaction: "buy",
      priceLabel: "CHF " + amount, price, priceAmount: amount,
      areaLabel: area + " m2", area, rooms: 3.5, roomsLabel: "3.5 rooms",
      listed: new Date(Date.UTC(2040, 0, 1 + 10 * i)).toISOString().slice(0, 10),
      photo: "https://example.com/listing/image/" + i, $canonicalUrl: "https://example.com/buy/" + (i + 1),
    };
  });
  await pool.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,observed_at,fields)
    SELECT $1,$2,$3,lpad(to_hex(i),64,'0'),(fields->>'listed')::date,fields
    FROM jsonb_array_elements($4) WITH ORDINALITY AS sample(fields,i)`,
    [pin.owner, pin.feed, pin.binding, JSON.stringify(records)]);
  return pin;
}
