import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { Hono } from "hono";
import { recordSearchRoutes } from "../../routes.js";
import { searchRecords } from "../../recordSearch.js";
import { validateDefinition } from "../../validate.js";
import type { ListingDefinition, Measure, PeriodStep } from "../../listing/types.js";
import type { Definition } from "../../types.js";
import { typedDefinition } from "./newsletterFixtures.js";

const price: Measure = { label: "Price", step: { helper: "median", params: { field: "price", variant: "upper" } } };
const unit = { label: "Unit price", step: { helper: "median", params: { field: "unitPrice", variant: "upper" } } } satisfies Measure;
const count: Measure = { label: "Supply", step: { helper: "count", params: {} } };
const group: PeriodStep = { helper: "groupByPeriod", params: { period: "month", dateField: "listed", dropFirst: true } };

export const fixtureListing: ListingDefinition = {
  version: 1, label: "Workshop", card: { title: "title", price: "price", badges: ["category"] },
  searchFields: ["key", "category", "quantity", "price"],
  filters: [
    { name: "category", kind: "enum", label: "Category", step: { helper: "groupByField", params: { field: "category" } } },
    { name: "quantity", kind: "range", label: "Quantity", step: { helper: "plausibleRange", params: { field: "quantity" } } },
    { name: "period", kind: "timeWindow", label: "Period", step: { helper: "inTimeWindow", params: { window: "all", dateField: "listed" } } },
  ],
  dedup: { label: "Keep earliest", step: { helper: "dedupByFields", params: { fields: ["key"], keep: "earliest", dateField: "listed", order: "dateDesc" } } },
  statistics: {
    ratios: [{ name: "unitPrice", numerator: "price", denominator: "quantity", decimals: 0 }],
    eligibility: [{ field: "price", min: 10, ignoreZero: true }, { field: "quantity", max: 100 }, { field: "unitPrice", min: 1 }],
    blocks: [
      {
        kind: "summary", label: "Supply", measures: [count, price, unit,
          { label: "Low", step: { helper: "min", params: { field: "quantity" } } }, { label: "High", step: { helper: "max", params: { field: "quantity" } } },
          { label: "Mean", step: { helper: "mean", params: { field: "quantity" } } }, { label: "P90", step: { helper: "percentile", params: { field: "quantity", fraction: 0.9 } } }]
      },
      { kind: "groupedTable", label: "Groups", group: { helper: "groupByField", params: { field: "category" } }, measures: [count, unit], orderMeasure: 1, selectFilter: "category" },
      { kind: "timeSeries", label: "Monthly price", group, measure: unit.step, comparisonFilter: "category" },
      { kind: "trend", label: "Direction", group, measure: { helper: "mean", params: { field: "unitPrice", rounding: "round" } }, direction: { helper: "trendDirection", params: {} } },
      { kind: "yearly", label: "Yearly prices", dateField: "listed", sampleField: "unitPrice", minSample: 10, minYears: 2, measures: [count, price, unit] },
      {
        kind: "histogram", label: "Distribution", bins: { helper: "histogram", params: { field: "price", niceSteps: [5, 10, 20] } },
        sizing: { low: 0.05, high: 0.95, target: 30, increment: 10, overflow: 1000, minBins: 1, minSample: 5 }
      },
    ],
  },
};

export async function seedListingBinding(pool: Pool, def: Definition) {
  const owner = randomUUID(), feed = randomUUID(), version = randomUUID(), binding = randomUUID();
  await pool.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true)", [owner]);
  await pool.query("INSERT INTO feeds(id,user_id,title,url,feed_type) VALUES ($1,$2,'Workshop','https://example.org/catalog','newsletter')", [feed, owner]);
  await pool.query(`WITH d AS (INSERT INTO adapter_definitions(user_id,name,kind) VALUES ($1,'Workshop','newsletter') RETURNING id)
    INSERT INTO adapter_definition_versions(id,user_id,definition_id,version,digest,definition,created_by)
    SELECT $2,$1,id,1,repeat('c',64),$3,$1 FROM d`, [owner, version, def]);
  await pool.query("UPDATE adapter_definitions SET current_version_id=$1 WHERE id=(SELECT definition_id FROM adapter_definition_versions WHERE id=$1)", [version]);
  await pool.query(`INSERT INTO feed_adapter_bindings(id,user_id,feed_id,definition_version_id,mode,publish_mode,include_in_search)
    VALUES ($1,$2,$3,$4,'active','item',false)`, [binding, owner, feed, version]);
  return { owner, feed, version, binding };
}

export async function seedListing(pool: Pool, size: number, listing = fixtureListing) {
  const { owner, feed, version, binding } = await seedListingBinding(pool, validateDefinition({ ...typedDefinition, view: { listing } }));
  await pool.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,observed_at,fields)
    SELECT $1,$2,$3,lpad(to_hex(i),64,'0'),day,
      jsonb_build_object('key','catalog-'||i,'title','Item '||i,'category',CASE WHEN i%2=0 THEN 'desk' ELSE 'lamp' END,
        'price',jsonb_build_object('amount',i*10,'currency','EUR'),'quantity',i%50+1,'listed',to_char(day,'YYYY-MM-DD'))
    FROM generate_series(1,$4::int) i CROSS JOIN LATERAL (SELECT date '2022-01-01'+(i%1100) AS day) date`, [owner, feed, binding, size]);
  await pool.query(`INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,
    card_index,identity_key,observed_at,fields,current_record_id)
    SELECT user_id,binding_id,$3,identity_key,'input-'||identity_key,0,identity_key,observed_at,fields,id FROM adapter_records
    WHERE user_id=$1 AND binding_id=$2`, [owner, binding, version]);
  await pool.query(`INSERT INTO adapter_record_observations(user_id,binding_id,definition_version_id,observation_key,input_id,
    card_index,identity_key,observed_at,fields)
    SELECT user_id,binding_id,$3,'f'||right(identity_key,63),'prior-'||identity_key,0,identity_key,observed_at-interval '1 month',fields
    FROM adapter_records WHERE user_id=$1 AND binding_id=$2 ORDER BY identity_key LIMIT $4`, [owner, binding, version, Math.floor(size / 4)]);
  return { owner, feed, version, binding };
}

export function listingApp(owner: string) {
  const app = new Hono();
  app.route("/records", recordSearchRoutes(searchRecords, async (c, next) => {
    c.set("userId", owner); c.set("verifiedSessionOwner", owner); await next();
  }));
  return app;
}
