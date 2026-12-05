import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { Context } from "hono";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
import { chronologicalSearchSql } from "../../lib/articleSearch.js";
import { reprocessRun } from "../reprocess.js";
import { runDefinitionPreview } from "../preview.js";
import { readReaderListing, type ViewQuery } from "../recordView.js";
import { computeListingView } from "../listing/compute.js";
import { identity } from "../identity.js";
import { copyAdapterRecords, copyCanonicalMatcher } from "../copyRecords.js";
import listingAlert from "../examples/listing-alert.definition.json" with { type: "json" };
import { bindFeed, createDefinition, pauseBinding, readListingPopulation, resolveObservation, saveVersion } from "../store.js";
import { processNextRun, routeMail } from "../worker.js";
import { validateDefinition } from "../validate.js";
import type { Definition, Value } from "../types.js";
import { card, typedDefinition as definition, typedFields as fields } from "./__tests__/newsletterFixtures.js";

let pool: Pool;
const getPool = vi.fn(() => pool);
vi.mock("../../lib/db.js", () => ({
  getPool: () => getPool(),
  queryOne: async (sql, params) => (await pool.query(sql, params)).rows[0] ?? null,
  queryRows: async (sql, params) => (await pool.query(sql, params)).rows,
}));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs: async () => ({ top_stories_enabled: true }) }));

const latest = { population: "latestPerListing" } as const;
const history = { population: "observations" } as const;
async function feed(owner: string = randomUUID()) {
  const id = randomUUID();
  await pool.query("INSERT INTO profiles(user_id,approved) VALUES ($1,true) ON CONFLICT DO NOTHING", [owner]);
  await pool.query("INSERT INTO feeds(id,user_id,title,url,feed_type) VALUES ($1,$2,'Samples',$3,'newsletter')", [id,owner,'https://example.org/listings/'+id]);
  return { owner, feed: id };
}
async function setup(optIn = false, owner?: string, def = definition) {
  const source = await feed(owner);
  const id = await createDefinition(source.owner, def.name, def.kind);
  const version = await saveVersion(source.owner, id, 0, def);
  const session = new Context(new Request("https://example.org/confirm"));
  session.set("userId", source.owner); session.set("isCron", false);
  const binding = await bindFeed(source.owner, { confirmed: true, feedId: source.feed, versionId: version.id,
    publishMode: def.publish?.mode ?? "item", mode: "active", includeInSearch: optIn }, session);
  return { ...source, binding, version: version.id };
}
async function deliver(s: Awaited<ReturnType<typeof setup>>, inputId: string, observedAt: string, cards: unknown[]) {
  const mail = { observedAt, messageId: inputId, sender: "sample@example.com", subject: "Listings", html: "",
    text: JSON.stringify({ cards }) };
  expect(await routeMail(s.owner, s.feed, mail)).toBe("queued");
  return processNextRun();
}
const early = "2026-03-01T00:00:00Z", late = "2026-03-02T00:00:00Z";

it("verifies only the resolver's mapped URL and exact listing ID within its destination policy", () => {
  const def = validateDefinition(listingAlert);
  const match = copyCanonicalMatcher(def);
  const origin = "https://example.com";
  const buy = origin + "/buy/001";
  expect(match({ listingId: "001", detailLink: buy })).toBe(buy);
  expect(match({ listingId: 1, detailLink: origin + "/buy/1" })).toBe(origin + "/buy/1");
  expect(match({ listingId: 1, detailLink: buy })).toBeUndefined();
  expect(match({ listingId: "001", link: buy })).toBeUndefined();
  for (const link of [buy + "?ref=test", buy + "#", buy + "?", buy + "#info", buy + "/", "https://example.org/buy/001",
    "https://other.example.com/buy/001", origin + "/go/001", origin + "/buy/002"])
    expect(match({ listingId: "001", detailLink: link })).toBeUndefined();
  for (const id of ["a_b", "manage", "x".repeat(65)])
    expect(match({ listingId: id, detailLink: origin + "/buy/" + id })).toBeUndefined();
  expect(match({ detailLink: buy })).toBeUndefined();
  const limited = { ...def, network: { ...def.network, pathPrefixes: ["/CL0/", "/rent"] } };
  expect(copyCanonicalMatcher(limited)({ listingId: "001", detailLink: buy })).toBeUndefined();
  const primary = { ...def, fields: def.fields.map(f => f.name === "detailLink" ? { ...f, name: "link" } : f) };
  expect(copyCanonicalMatcher(primary)({ listingId: "001", link: buy })).toBe(buy);
  expect(copyCanonicalMatcher({ ...def, resolveLinks: undefined })).toBeUndefined();
  expect(copyCanonicalMatcher({ ...def, identity: { fields: ["title"] } })).toBeUndefined();
  const params = listingAlert.resolveLinks.params;
  const overlap = validateDefinition({ ...listingAlert, resolveLinks: { ...listingAlert.resolveLinks,
    params: { ...params, canonical: { origin: params.embeddedDestination.origin, path: "/CL0/{id}" } } } });
  expect(copyCanonicalMatcher(overlap)({ listingId: "001", detailLink: "https://example.org/CL0/001" })).toBeUndefined();
});

it("bounds declared indexes, scalar identity paths and observation keys", () => {
  expect(validateDefinition(definition)).toBe(definition);
  expect(() => validateDefinition({ ...definition, fields: [...fields, ...["x","y"].map(name => ({name,type:"text",filterable:true}))] })).toThrow("eight");
  expect(() => validateDefinition({ ...definition, identity: { ...definition.identity, source: "unmapped.path" } })).toThrow("/identity/source");
  expect(() => validateDefinition({ ...definition, identity: { ...definition.identity, scope: ["source","owner"] } })).toThrow("/identity/scope");
  expect(() => validateDefinition({ ...definition, observationKey: ["messageId","cardIndex","source"] })).toThrow("/observationKey");
});

it("accepts cards awaiting a declared resolver field without requiring a fabricated extraction column", () => {
  const result = runDefinitionPreview({ ...definition,
    fields:[{name:"listingId",type:"text",required:true}, {name:"title",type:"text",required:true}],
    extract:{lines:{delimiter:" | ",columns:[{field:"title",index:0}]}},
    identity:{source:"resolved.listingId",scope:["owner","source"]},
  }, {kind:"newsletter",sender:"sample@example.com",subject:"Listings",body:"Lamp"});
  expect(result).toMatchObject({items:[{title:"Lamp"}],identityKeys:[null],cardIndices:[0],rejected:[]});
});

it("allows a resolver-only column to be absent from layouts while checking the other fields", () => {
  const def: Definition = { ...definition,
    fields: [{ name: "listingId", type: "text", required: true }, { name: "title", type: "text" }],
    identity: { source: "resolved.listingId", scope: ["owner", "source"] },
    extract: { html: { layouts: [{ name: "sample", items: ".card", columns: [{ field: "title" }] }] } },
  };
  const result = runDefinitionPreview(def, { kind: "newsletter", sender: "sample@example.com", subject: "Listings",
    body: '<div class="card">Lamp</div>' });
  expect(result).toMatchObject({ outcome: "matched", items: [{ title: "Lamp" }], identityKeys: [null], cardIndices: [0] });
  expect(() => validateDefinition({ ...def, fields: [...def.fields, { name: "caption", type: "text" }] }))
    .toThrow("missing extraction column");
});

it("keeps ordinary field-identity definitions on their original coercion and deduplication path", () => {
  const def: Definition = { ...definition,
    fields: [{ name: "title", type: "text" }, { name: "active", type: "boolean" }, { name: "price", type: "money", currency: "EUR" }],
    extract: { json: { items: "$[*]", columns: ["title", "active", "price"].map(field => ({ field, path: "$." + field })) } },
    identity: { fields: ["title"] },
  };
  delete def.observationKey;
  const cards = [{ title: "Lamp", active: true, price: 1 }, { title: "Lamp", active: "false", price: { amount: 2, currency: "EUR" } }];
  const result = runDefinitionPreview(def, { kind: "newsletter", sender: "sample@example.com", subject: "Listings", body: JSON.stringify(cards) });
  expect(result).toEqual({ items: [{ title: "Lamp" }], identityKeys: [identity(["title"], { title: "Lamp" })], rejected: [],
    warnings: ["Item 1: invalid field active", "Item 1: invalid field price"] });
});

it("uses source identities for dated statistics and keeps pending cards in observations", () => {
  const def: Definition = {
    ...definition,
    fields: [...fields, { name: "observedAt", type: "date" }],
    extract: { json: { ...definition.extract.json, columns: [...definition.extract.json.columns,
      { field: "observedAt", path: "$.listed" }] } },
    view: { statistics: [
      { name: "observations", population: "observations", pipeline: [{ helper: "count", params: {} }] },
      { name: "latestQuantity", population: "latestPerListing", pipeline: [{ helper: "max", params: { field: "quantity" } }] },
      { name: "changes", population: "observations", pipeline: [
        { helper: "groupByField", params: { field: "key" } },
        { helper: "observedChange", params: { field: "quantity", listingField: "key", dateField: "observedAt" } },
      ] },
    ] },
  };
  const cards = [card("a", 80), {}, { title: "Pending", quantity: 100 }, { ...card("a", 90), listed: "2026-03-01" }];
  const result = runDefinitionPreview(def, { kind: "newsletter", sender: "sample@example.com",
    subject: "Listings", body: JSON.stringify({ cards }) });
  expect(result.cardIndices).toEqual([0, 2, 3]);
  expect(result.identityKeys).toEqual([identity(["key"], {key:"a"}), null, identity(["key"], {key:"a"})]);
  expect(result.statistics).toEqual({ observations: 3, latestQuantity: 40, changes: [{ key: "a", value: -5 }] });
});

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("typed records on the restored baseline", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });


  it("reads all display pages at tied timestamps and refuses partial statistics above the view limit", async () => {
    const listing = { version: 1 as const, label: "Workshop listings", card: { title: "title" } };
    const s = await setup(false, undefined, { ...definition, view: { listing } });
    async function insert(start: number, end: number) {
      await pool.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,observed_at,fields)
        SELECT $1,$2,$3,lpad(to_hex(i),64,'0'),$4,jsonb_build_object('title','Item ' || i, 'quantity', i)
        FROM generate_series($5::integer,$6::integer) AS i`, [s.owner, s.feed, s.binding, early, start, end]);
    }
    await insert(1, 103);
    const data = await readReaderListing(s.owner, s.binding);
    expect(data.records).toHaveLength(103);
    expect(new Set(data.records.map(row => row.title)).size).toBe(103);
    expect(data.records.every(row => !Object.hasOwn(row, "quantity"))).toBe(true);
    await insert(104, 5001);
    await expect(readReaderListing(s.owner, s.binding)).rejects.toMatchObject({ status: 413 });
  });

  it("retains individual cards and original indices, ignores redelivery and selects the newest observation", async () => {
    const s = await setup(), read = options => readListingPopulation(s.owner,s.binding,options);
    const input = [{}, card("a",100), { ...card("a",80), price:{amount:80,currency:"EUR"} }, { title: "Unknown", price: 20 }, { title: "Unknown", price: 15 }];
    await deliver(s,"issue-two",late,input);
    expect(await deliver(s,"issue-two",late,[card("a",1)])).toEqual({ processed: false });
    await deliver(s,"issue-one",early,[card("a",90),{title:"Older pending"}]);
    const observations = await read(history);
    expect(observations).toHaveLength(6);
    expect(observations.filter(o => o.identityKey === null)).toHaveLength(3);
    expect(observations.find(o => o.cardIndex === 2)).toMatchObject({ inputId: "issue-two",
      definitionVersionId: s.version, observedAt: "2026-03-02T00:00:00.000Z", fields: { price: { amount: 80, currency: "EUR" } } });
    expect(await read(latest)).toMatchObject([{ fields: { price: { amount: 80 } } }]);
    const older = observations.find(o => o.fields.title === "Older pending");
    await resolveObservation(s.owner,s.binding,older.id,"a");
    expect(await read(latest)).toMatchObject([{ fields: { price: { amount: 80 } } }]);
    const pending = observations.find(o => o.cardIndex === 3);
    await resolveObservation(s.owner,s.binding,pending.id,"a");
    await resolveObservation(s.owner,s.binding,pending.id,"a");
    await expect(resolveObservation(s.owner,s.binding,pending.id,"b")).rejects.toThrow("unavailable");
    expect(await read(latest)).toMatchObject([{ fields: { key:"a", price: { amount: 20 } } }]);
    expect(await read({ ...history,filters:[{field:"key",op:"eq",value:"a"}] })).toHaveLength(5);
    const original = await pool.query("SELECT fields FROM adapter_record_observations WHERE user_id=$1 AND id=$2",[s.owner,pending.id]);
    expect(original.rows[0].fields).not.toHaveProperty("key");
    expect(await read(history)).toHaveLength(6);
    expect((await pool.query("SELECT title FROM articles WHERE user_id=$1",[s.owner])).rows).toEqual([{ title: "Unknown" }]);
  });

  it("preserves typed issue children and cross-issue listing history through resolution and replay", async () => {
    const s = await setup(false, undefined, { ...definition, publish: { mode: "issue" } });
    const read = (options: ViewQuery) => readListingPopulation(s.owner, s.binding, options);
    const run = async (inputId: string) => (await pool.query(
      "SELECT id,generation,counts FROM adapter_runs WHERE user_id=$1 AND binding_id=$2 AND checkpoint->>'inputId'=$3",
      [s.owner, s.binding, inputId])).rows[0];
    const children = async () => (await pool.query(
      "SELECT id,article_id,fields FROM adapter_records WHERE user_id=$1 AND binding_id=$2 ORDER BY id", [s.owner, s.binding])).rows;

    await deliver(s, "recent", late, [{}, card("a", 40), card("a", 20), { title: "<Pending>", price: 5 }]);
    const recent = await run("recent");
    expect(recent.counts).toMatchObject({ extracted: 4, items: 3, rejected: 1, inserted: 1, articlesInserted: 1 });
    await deliver(s, "earlier", early, [card("a", 70)]);
    const earlier = await run("earlier");
    expect(earlier.counts).toMatchObject({ extracted: 1, items: 1, inserted: 1, articlesInserted: 1 });
    const listingKey = identity(["key"], { key: "a" });
    expect(await read(latest)).toMatchObject([{ inputId: "recent", cardIndex: 2, identityKey: listingKey, fields: { price: { amount: 20 } } }]);
    const lowerPrice = { field: "price", op: "lt", value: { amount: 50, currency: "EUR" } } as const;
    expect(await read({ ...history, filters: [lowerPrice] })).toHaveLength(3);
    const pending = (await read(history)).find(o => o.identityKey === null);
    await resolveObservation(s.owner, s.binding, pending.id, "b");
    await resolveObservation(s.owner, s.binding, pending.id, "b");
    const observations = await read(history);
    expect(observations).toHaveLength(4);
    expect(observations.filter(o => o.identityKey === listingKey)).toHaveLength(3);
    expect(await read({ ...latest, filters: [lowerPrice] })).toHaveLength(2);
    const records = await children();
    expect(records.filter(r => r.article_id === recent.id)).toHaveLength(2);
    expect(records.filter(r => r.article_id === earlier.id)).toHaveLength(1);
    expect((await pool.query("SELECT content FROM articles WHERE user_id=$1 AND id=$2", [s.owner, recent.id])).rows[0].content)
      .toContain("&lt;Pending&gt;");

    for (const delivery of [earlier, recent]) {
      expect(await reprocessRun(s.owner, delivery.id, delivery.generation)).toBe(true);
      expect(await processNextRun()).toEqual({ processed: true });
    }
    expect((await run("recent")).counts).toMatchObject({ extracted: 4, items: 3, inserted: 0, articlesInserted: 0 });
    expect(await children()).toEqual(records);
    expect(await read(history)).toEqual(observations);
    expect(await read({ ...latest, filters: [{ field: "key", op: "eq", value: "a" }] })).toMatchObject([{ inputId: "recent" }]);
  });

  it("keeps an all-pending issue distinct from an empty issue and respects article deletion on replay", async () => {
    const s = await setup(false, undefined, { ...definition, publish: { mode: "issue" }, emptyResult: { when: "noItems" } });
    await deliver(s, "pending", early, [{ title: "Pending" }]);
    await deliver(s, "empty", late, []);
    const runs = (await pool.query(`SELECT j.id,j.counts,a.content FROM adapter_runs j JOIN articles a ON a.id=j.id
      AND a.user_id=j.user_id WHERE j.user_id=$1 AND j.binding_id=$2 AND a.feed_id=$3 ORDER BY j.started_at`,
      [s.owner, s.binding, s.feed])).rows;
    expect(runs).toMatchObject([
      { counts: { extracted: 1, items: 1, inserted: 0, articlesInserted: 1, empty: false }, content: "<dl><dt>Status</dt><dd>Pending</dd><dt>title</dt><dd>Pending</dd></dl>" },
      { counts: { extracted: 0, items: 0, inserted: 0, articlesInserted: 1, empty: true }, content: "<p>No items in this issue.</p>" },
    ]);
    await pool.query("DELETE FROM articles WHERE user_id=$1 AND feed_id=$2", [s.owner, s.feed]);
    const [pending] = await readListingPopulation(s.owner, s.binding, history);
    await resolveObservation(s.owner, s.binding, pending.id, "a");
    for (const run of runs) {
      expect(await reprocessRun(s.owner, run.id, 1)).toBe(true);
      await processNextRun();
    }
    expect((await pool.query("SELECT article_id FROM adapter_records WHERE user_id=$1 AND binding_id=$2",
      [s.owner, s.binding])).rows).toEqual([{ article_id: null }]);
    expect((await pool.query("SELECT id FROM articles WHERE user_id=$1 AND feed_id=$2", [s.owner, s.feed])).rowCount).toBe(0);
    expect(await readListingPopulation(s.owner, s.binding, history)).toMatchObject([{ id: pending.id, fields: { key: "a" } }]);
  });

  it("replays an older item delivery without rewriting the newer listing or its article", async () => {
    const s = await setup();
    await deliver(s, "first", early, [card("a", 40)]);
    await deliver(s, "second", late, [card("a", 20)]);
    const before = await readListingPopulation(s.owner, s.binding, history);
    const { rows: [first] } = await pool.query(
      "SELECT id FROM adapter_runs WHERE user_id=$1 AND binding_id=$2 AND checkpoint->>'inputId'='first'", [s.owner, s.binding]);
    await pool.query("UPDATE articles SET title='Edited title' WHERE user_id=$1 AND feed_id=$2", [s.owner, s.feed]);
    expect(await reprocessRun(s.owner, first.id, 1)).toBe(true);
    await processNextRun();
    expect(await readListingPopulation(s.owner, s.binding, history)).toEqual(before);
    expect(await readListingPopulation(s.owner, s.binding, latest)).toMatchObject([{ inputId: "second", fields: { price: { amount: 20 } } }]);
    expect((await pool.query("SELECT title FROM articles WHERE user_id=$1 AND feed_id=$2", [s.owner, s.feed])).rows)
      .toEqual([{ title: "Edited title" }]);
  });

  it("backfills observations on replay of a C1 issue without changing its child IDs", async () => {
    const def: Definition = { ...definition, identity: { fields: ["key"] }, publish: { mode: "issue" } };
    delete def.observationKey;
    const s = await setup(false, undefined, def);
    await deliver(s, "original", early, [card("a", 12), card("a", 9)]);
    const { rows: [run] } = await pool.query(
      "UPDATE adapter_runs SET checkpoint=checkpoint-'inputId' WHERE user_id=$1 AND binding_id=$2 RETURNING id,idempotency_key",
      [s.owner, s.binding]);
    await pool.query("DELETE FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2", [s.owner, s.binding]);
    const records = async () => (await pool.query(
      "SELECT id,article_id,identity_key FROM adapter_records WHERE user_id=$1 AND binding_id=$2", [s.owner, s.binding])).rows;
    const original = await records();
    expect(original).toMatchObject([{ article_id: run.id }]);
    expect(await readListingPopulation(s.owner, s.binding, latest)).toMatchObject([{ id: original[0].id, inputId: null }]);
    for (const generation of [1, 2]) {
      expect(await reprocessRun(s.owner, run.id, generation)).toBe(true);
      await processNextRun();
      expect(await records()).toEqual(original);
      expect(await readListingPopulation(s.owner, s.binding, history)).toMatchObject([
        { inputId: run.idempotency_key, cardIndex: 1, fields: { price: { amount: 9, currency: "EUR" } } },
      ]);
      expect((await pool.query("SELECT counts FROM adapter_runs WHERE user_id=$1 AND id=$2", [s.owner, run.id])).rows[0].counts)
        .toMatchObject({ extracted: 2, items: 1, inserted: 0, articlesInserted: 0 });
    }
  });

  it("filters every typed slot, sorts numeric amounts, and seeks through missing values", async () => {
    const s = await setup(), read = options => readListingPopulation(s.owner,s.binding,options);
    await deliver(s,"issue",late,[card("a",10,"Same"),card("b",2,"Same"),{resolved:{listingId:"c"}, title:"Other"}]);
    const operands: Record<string,Value> = { price: { amount: 2,currency:"EUR" }, quantity: 1, listed: "2026-03-02",
      available: true, category: "lamp", title: "Same", link: "https://example.org/listings/lamp" };
    for (const [field,value] of Object.entries(operands)) {
      const page = await read({ ...history, filters: [{ field,op:"eq",value }] });
      expect(page.length).toBe(["price","quantity"].includes(field) ? 1 : 2);
    }
    const sort = {field:"price",direction:"asc"};
    const first = await read({ ...latest,sort,limit:1 });
    expect(first[0].fields.key).toBe("b");
    expect((await read({ ...latest,sort,after:first[0].cursor })).map(r => r.fields.key)).toEqual(["a","c"]);
    expect(await read({ ...latest, filters: [{field:"quantity",op:"gte",value:2},{field:"title",op:"eq",value:"Same"}] }))
      .toMatchObject([{ fields:{key:"a"} }]);
    await expect(read({ ...history,sort:{field:"missing",direction:"desc"} })).rejects.toThrow("filterable");
    await expect(read({ ...history,filters:[{field:"price",op:"lt",value:{amount:10,currency:"USD"}}] })).rejects.toThrow("typed");
    const indexes = await pool.query("SELECT indexname FROM pg_indexes WHERE tablename='adapter_record_values'");
    expect(indexes.rows.map(i => i.indexname)).toEqual(expect.arrayContaining(["adapter_values_text","adapter_values_num","adapter_values_bool","adapter_values_date"]));
  });

  it("stores layout values losslessly and passes both populations to the listing reader", async () => {
    const def: Definition = {
      ...definition,
      identity: { source: "key", scope: ["owner", "source"] },
      fields: [
        { name: "key", type: "text" }, { name: "title", type: "text", fromInput: "subject" },
        { name: "observedAt", type: "text", fromInput: "receivedAt", required: true },
        { name: "label", type: "text" },
        { name: "price", type: "money", currency: "EUR", filterable: true, derive: { helper: "parseMoney",
          params: { field: "label", locale: "en-US", currency: "EUR", qualifiers: ["upon request", "negotiable"] } } },
        { name: "month", type: "month", filterable: true }, { name: "available", type: "boolean" },
        { name: "tags", type: "textList", filterable: true }, { name: "gallery", type: "urlList" },
      ],
      extract: { html: { layouts: [{ name: "sample", items: ".card", columns: [
        { field: "key", attribute: "data-key" }, { field: "label", selector: "span" },
        { field: "month", attribute: "data-month" }, { field: "available", attribute: "data-available" },
        { field: "tags", all: { selector: "b", limit: 2 } }, { field: "gallery", all: { selector: "img", attribute: "src", limit: 2 } },
      ] }] }, expectedCount: { source: "subject", grammar: "leadingInteger", whenPresent: true,
        compare: "recognizedCards", onMismatch: "warn" } },
      view: { listing: { version: 1, label: "Listings", card: { title: "title", price: "price", badges: ["month", "available"] } } },
    };
    const s = await setup(false, undefined, def);
    const image = "https://example.org/listings/lamp";
    const html = ["upon request", "20 EUR negotiable", "10 EUR"].map((label, i) =>
      `<div class="card" data-key="${i}" data-month="2026-03" data-available="false"><span>${label}</span><b>lamp</b><img src="${image}"></div>`).join("");
    expect(await routeMail(s.owner, s.feed, { observedAt: late, messageId: "layout", subject: "3 listings",
      sender: "sample@example.com", html, text: "" })).toBe("queued");
    expect(await processNextRun()).toEqual({ processed: true });
    const slots = await pool.query(`SELECT o.fields, v.value_num::float8 AS amount, v.currency, v.qualifier
      FROM adapter_record_values v JOIN adapter_record_observations o ON o.id = v.observation_id
      WHERE v.user_id=$1 AND v.binding_id=$2 AND v.field_name='price' ORDER BY o.card_index`, [s.owner, s.binding]);
    expect(slots.rows).toMatchObject([
      { fields: { price: { amount: null, currency: "EUR", qualifier: "upon request" }, observedAt: late,
        month: "2026-03", available: false, gallery: [image], tags: ["lamp"] }, amount: null, currency: "EUR", qualifier: "upon request" },
      { fields: { price: { amount: 20, currency: "EUR", qualifier: "negotiable" } }, amount: 20, qualifier: "negotiable" },
      { amount: 10, qualifier: null },
    ]);
    for (const population of [history, latest]) {
      const options: ViewQuery = { ...population, filters: [{ field: "tags", op: "eq", value: ["lamp"] }],
        sort: { field: "price", direction: "asc" }, limit: 2 };
      const read = (after?: ViewQuery["after"]) => readListingPopulation(s.owner, s.binding, { ...options, after });
      const first = await read();
      expect(first[1].cursor.value).toEqual({ amount: 20, currency: "EUR", qualifier: "negotiable" });
      const last = await read(first[1].cursor);
      expect(last.map(row => row.cursor.value)).toEqual([null]);
      expect(await read(last[0].cursor)).toEqual([]);
      const records = [...first, ...last].map(row => row.fields);
      expect(records[0]).not.toHaveProperty("gallery");
      expect(records[0]).not.toHaveProperty("tags");
      const view = computeListingView(def.view.listing, records, {}, { now: Date.parse(late), timeZone: "UTC" });
      expect(view.cards.map(c => c.price)).toEqual(["10 EUR", "20 EUR negotiable", "upon request"]);
      expect(view.cards[0]).toMatchObject({ title: "3 listings", badges: ["2026-03", "false"] });
    }
  });

  it("keeps pre-migration current records and their deleted article links through the first observations", async () => {
    const s = await setup();
    await pool.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields,observed_at)
      VALUES ($1,$2,$3,$4,$5,$6)`, [s.owner,s.feed,s.binding,identity(["key"],{key:"a"}),{key:"a",title:"Existing"},late]);
    expect(await readListingPopulation(s.owner,s.binding,latest)).toMatchObject([{inputId:null, fields:{title:"Existing"}}]);
    expect(await readListingPopulation(s.owner,s.binding,history)).toEqual([]);
    await deliver(s,"early",early,[card("a",6)]);
    expect(await readListingPopulation(s.owner,s.binding,latest)).toMatchObject([{fields:{title:"Existing"}}]);
    await deliver(s,"new","2026-03-03T00:00:00Z",[card("a",4)]);
    expect(await readListingPopulation(s.owner,s.binding,latest)).toMatchObject([{inputId:"new", fields:{price:{amount:4}}}]);
    expect((await pool.query("SELECT id FROM articles WHERE feed_id=$1",[s.feed])).rows).toEqual([]);
  });

  it("uses the owner and binding numeric index for a selective sorted observation page", async () => {
    const s = await setup();
    await deliver(s,"issue",late,Array.from({length:400},(_,i) => card("key-"+i,i)));
    await pool.query("ANALYZE adapter_record_values");
    await pool.query("ANALYZE adapter_record_observations");
    const client = await pool.connect();
    const query = vi.spyOn(client,"query");
    getPool.mockReturnValueOnce({connect: async () => client} as Pool);
    let plan: string;
    try {
      const result = await readListingPopulation(s.owner,s.binding,{...history,
        filters:[{field:"price",op:"gte",value:{amount:397,currency:"EUR"}}],sort:{field:"price",direction:"asc"},limit:1});
      expect(result[0].fields.price).toEqual({amount:397,currency:"EUR"});
      const [sql, args] = query.mock.calls.find(([statement]) => typeof statement === "string" && statement.includes("JOIN adapter_record_values"));
      plan = JSON.stringify((await pool.query("EXPLAIN (FORMAT JSON) " + sql, args)).rows);
    } finally { query.mockRestore(); }
    expect(plan).toContain("adapter_values_num");
  });

  it("checks both binding and child ownership and fences disabled or paused resolutions", async () => {
    const a = await setup(), b = await setup(), other = await setup(false,a.owner);
    await deliver(a,"input",late,[{ title:"Pending" },card("a",1)]);
    await deliver(other,"input",late,[card("a",2)]);
    const [pending] = (await readListingPopulation(a.owner,a.binding,history)).filter(o => !o.identityKey);
    await expect(readListingPopulation(b.owner,a.binding,latest)).rejects.toThrow("unavailable");
    await expect(resolveObservation(b.owner,a.binding,pending.id,"x")).rejects.toThrow("unavailable");
    await expect(resolveObservation(a.owner,other.binding,pending.id,"x")).rejects.toThrow("unavailable");
    expect(await readListingPopulation(a.owner,other.binding,latest)).toMatchObject([{fields:{price:{amount:2}}}]);
    await pool.query("UPDATE articles SET user_id=$1 WHERE feed_id=$2", [b.owner,a.feed]);
    expect(await readListingPopulation(a.owner,a.binding,latest)).toEqual([]);
    expect(await readListingPopulation(a.owner,a.binding,history)).toEqual([pending]);
    await expect(resolveObservation(a.owner,a.binding,pending.id,"a")).rejects.toThrow("unavailable");
    await pauseBinding(a.owner,a.binding);
    await expect(resolveObservation(a.owner,a.binding,pending.id,"x")).rejects.toThrow("inactive");
  });

  it("preserves ordinary search without bindings and applies opt-in before counts, ranking and clustering", async () => {
    const s = await feed(), scopes = new Set(["articles:read"]);
    await pool.query("INSERT INTO articles(user_id,feed_id,url,title,published_at) VALUES ($1,$2,'https://example.org/ordinary','Lamp',now())", [s.owner,s.feed]);
    async function search() {
      const { executeReadTool } = await import("../../lib/mcpReadTools.js");
      const results = [];
      for (const sort of ["newest","relevance"]) {
        const response = await executeReadTool(s.owner,scopes,"search",{query:"Lamp",sort,include_total:true});
        results.push({ hits:response.results, total:response.total_count });
      }
      return results;
    }
    const ordinary = await search();
    expect(ordinary[0].total).toBe(1);
    const hidden = await setup(false,s.owner), visible = await setup(true,s.owner);
    const now = new Date().toISOString();
    await deliver(hidden,"one",now,[card("a",1)]);
    expect(await search()).toEqual(ordinary);
    await deliver(visible,"one",now,[card("a",2)]);
    for (const page of await search()) {
      expect(page.total).toBe(3);
      expect(page.hits.map(r => r.feed_id).sort()).toEqual([s.feed,visible.feed,visible.feed].sort());
    }
    const ui = await pool.query(chronologicalSearchSql,[s.owner,"lamp",10]);
    expect(ui.rows.map(r => r.feed_id).sort()).toEqual([s.feed,visible.feed].sort());
    const { clusterTopStories } = await import("../../lib/storyClusters.js");
    expect(await clusterTopStories(s.owner)).toMatchObject({reason:"only 2 articles in window"});
  });

  it("aborts the entire operator transaction if a later source batch conflicts with live history", async () => {
    const s = await setup();
    await deliver(s,"live",early,[card("existing",3)]);
    const client = await pool.connect();
    try {
      await client.query(`CREATE TABLE copy_collision(owner_key text,feed_id uuid,id int,label text,seen date,title text)`);
      await client.query(`INSERT INTO copy_collision SELECT $1,$2,i,
        CASE WHEN i=26 THEN 'existing' ELSE 'key-'||i END, '2026-03-02'::date,'Sample'
        FROM generate_series(1,26) i`, [s.owner,s.feed]);
      const mapping = {table:"copy_collision",ownerColumn:"owner_key",feedColumn:"feed_id",idColumn:"id",dateColumn:"seen",
        columns:{label:"key",title:"title"}};
      await expect(copyAdapterRecords(client,s.owner,s.binding,"apply",mapping)).rejects.toThrow("conflicts");
      expect(await readListingPopulation(s.owner,s.binding,history)).toMatchObject([{inputId:"live",fields:{key:"existing"}}]);
      expect(await readListingPopulation(s.owner,s.binding,latest)).toHaveLength(1);
    } finally { client.release(); }
  });

  it("checks copy collisions by listing identity and rolls back only imported issue-mode rows", async () => {
    const s = await setup(false, undefined, { ...definition, publish: { mode: "issue" } });
    const client = await pool.connect();
    const mapping = { table: "issue_copy", ownerColumn: "owner_key", feedColumn: "feed", idColumn: "id",
      dateColumn: "seen", columns: { label: "key", caption: "title" } };
    const copy = (mode: "apply" | "rollback") => copyAdapterRecords(client, s.owner, s.binding, mode, mapping);
    try {
      await deliver(s, "live", early, [card("a", 7)]);
      await client.query("CREATE TABLE issue_copy(owner_key text,feed uuid,id int,seen date,label text,caption text)");
      await client.query("INSERT INTO issue_copy VALUES($1,$2,1,$3,'a','Sample')", [s.owner, s.feed, late]);
      await expect(copy("apply")).rejects.toThrow("conflicts");
      await client.query("UPDATE issue_copy SET label='b' WHERE owner_key=$1 AND feed=$2", [s.owner, s.feed]);
      expect(await copy("apply")).toEqual({ matched: 1, inserted: 1 });
      await deliver(s, "next", early, [card("b", 9)]);
      const options: ViewQuery = { ...latest, filters: [{ field: "key", op: "eq", value: "b" }] };
      expect(await readListingPopulation(s.owner, s.binding, options)).toMatchObject([{ inputId: "issue_copy/1" }]);
      expect(await copy("rollback")).toEqual({ removed: 1 });
      expect(await readListingPopulation(s.owner, s.binding, options)).toMatchObject([{ inputId: "next", fields: { price: { amount: 9 } } }]);
      expect(await readListingPopulation(s.owner, s.binding, history)).toHaveLength(2);
      expect((await client.query("SELECT id FROM articles WHERE user_id=$1 AND feed_id=$2", [s.owner, s.feed])).rowCount).toBe(2);
    } finally { client.release(); }
  });

  it("projects only verified copy links and removes their verification when restoring a live record", async () => {
    const def = validateDefinition({ ...listingAlert, publish: { mode: "items", titleField: "title" } });
    const s = await setup(false, undefined, def);
    const client = await pool.connect();
    const mapping = { table: "legacy_cards", ownerColumn: "owner_key", feedColumn: "feed", idColumn: "entry",
      dateColumn: "seen", columns: { listing: "listingId", caption: "title", target: "detailLink" } };
    const copy = (mode: "dry-run" | "apply" | "rollback") => copyAdapterRecords(client, s.owner, s.binding, mode, mapping);
    async function links() {
      const { listing, network, records } = await readReaderListing(s.owner, s.binding);
      const { cards } = computeListingView(listing, records, {}, { network, now: 0, timeZone: "UTC" });
      return Object.fromEntries(cards.map(card => [card.title, card.link]));
    }
    const buy = "https://example.com/buy/001", rent = "https://example.com/rent/R-4";
    try {
      await client.query("CREATE TABLE legacy_cards(owner_key text,feed uuid,entry int,seen date,listing text,caption text,target text)");
      await client.query(`INSERT INTO legacy_cards VALUES
        ($1,$2,1,$3,'001','Buy','https://EXAMPLE.com:443/buy/001'),
        ($1,$2,2,$3,'002','Tracker',$4),($1,$2,3,$3,'003','Mismatch',$5),($1,$2,4,$3,'R-4','Rent',$6)`,
        [s.owner, s.feed, late, "https://example.org/CL0/" + encodeURIComponent("https://example.com/buy/002"), buy, rent]);
      expect(await copy("dry-run")).toEqual({ matched: 4, inserted: 4 });
      expect(await readListingPopulation(s.owner, s.binding, history)).toEqual([]);
      expect(await copy("apply")).toEqual({ matched: 4, inserted: 4 });
      const expected = { Buy: buy, Tracker: null, Mismatch: null, Rent: rent };
      expect(await links()).toEqual(expected);
      const observations = () => client.query(`SELECT id,resolution FROM adapter_record_observations
        WHERE user_id=$1 AND binding_id=$2 AND copied ORDER BY input_id`, [s.owner, s.binding]);
      const { rows } = await observations();
      expect(rows.map(row => row.resolution)).toEqual([
        { listingId: "001", $canonicalUrl: buy }, null, null, { listingId: "R-4", $canonicalUrl: rent },
      ]);
      await client.query("UPDATE legacy_cards SET target='https://example.com/buy/002' WHERE entry=2");
      expect(await copy("apply")).toEqual({ matched: 4, inserted: 0 });
      expect((await observations()).rows).toEqual(rows);
      expect(await links()).toEqual(expected);

      await client.query(`INSERT INTO legacy_cards VALUES
        ($1,$2,5,'2026-03-03','R-4','Later mismatch',$3)`, [s.owner, s.feed, buy]);
      expect(await copy("apply")).toEqual({ matched: 5, inserted: 1 });
      expect(await links()).toEqual({ Buy: buy, Tracker: null, Mismatch: null, "Later mismatch": null });

      // An older live observation with an owner-attached ID has no verified URL of its own.
      const mail = { observedAt: early, messageId: "live", sender: "sample@example.com", subject: "1 listing", text: "",
        html: '<article><h2>Live</h2><a href="https://example.org/go/manage">Details</a></article>' };
      expect(await routeMail(s.owner, s.feed, mail)).toBe("queued");
      expect(await processNextRun()).toEqual({ processed: true });
      const pending = (await readListingPopulation(s.owner, s.binding, history)).find(row => row.identityKey === null);
      await resolveObservation(s.owner, s.binding, pending.id, "001");
      expect(await copy("rollback")).toEqual({ removed: 5 });
      expect((await observations()).rows).toEqual([]);
      expect(await links()).toEqual({ Live: null });
      await expect(copy("apply")).rejects.toThrow("conflicts");
      expect((await observations()).rows).toEqual([]);
      expect(await links()).toEqual({ Live: null });
    } finally { client.release(); }
  });

  it("copies a nullable money object and bounded lists through the same typed storage", async () => {
    const def: Definition = { ...definition,
      fields: [...fields, { name: "tags", type: "textList" }, { name: "gallery", type: "urlList" }],
      extract: { json: { ...definition.extract.json, columns: [...definition.extract.json.columns,
        { field: "tags", path: "$.tags" }, { field: "gallery", path: "$.gallery" }] } },
    };
    const s = await setup(false, undefined, def);
    const client = await pool.connect();
    try {
      await client.query(`CREATE TABLE sample_offers(owner_key text, feed_key uuid, entry int, seen date,
        cost jsonb, tags text[], gallery jsonb)`);
      const price = { amount: null, currency: "EUR", qualifier: "upon request" };
      const image = "https://example.org/listings/image";
      await client.query("INSERT INTO sample_offers VALUES ($1,$2,1,$3,$4,$5,$6)",
        [s.owner, s.feed, early, price, ["lamp"], JSON.stringify([image])]);
      const mapping = { table: "sample_offers", ownerColumn: "owner_key", feedColumn: "feed_key",
        idColumn: "entry", dateColumn: "seen", columns: { entry: "key", seen: "title", cost: "price", tags: "tags", gallery: "gallery" } };
      expect(await copyAdapterRecords(client, s.owner, s.binding, "apply", mapping)).toEqual({ matched: 1, inserted: 1 });
      const { rows } = await client.query("SELECT fields FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2",
        [s.owner, s.binding]);
      expect(rows).toMatchObject([{ fields: { price, tags: ["lamp"], gallery: [image] } }]);
    } finally { client.release(); }
  });

  it("copies only mapped, owned source rows and rolls back imports while preserving live observations", async () => {
    const a = await setup(), b = await setup();
    const mapping = {table:"sample_listings",ownerColumn:"owner_key",feedColumn:"source_key",idColumn:"entry",dateColumn:"seen",
      columns:{listing:"key",caption:"title",amount:"price",active:"available"}};
    const client = await pool.connect();
    const run = (mode: "apply" | "dry-run" | "rollback", owner = a.owner, m = mapping) =>
      copyAdapterRecords(client,owner,a.binding,mode,m);
    const scratch = await mkdtemp(join(tmpdir(), "record-mapping-"));
    const mappingFile = join(scratch, "mapping.json");
    async function cli(mode: "apply" | "dry-run" | "rollback") {
      const local = new URL(pool.options.connectionString);
      const runner = fileURLToPath(new URL("../../../node_modules/.bin/tsx", import.meta.url));
      const path = fileURLToPath(new URL("../../../../tools/db/copy-adapter-records.mts", import.meta.url));
      const { stdout } = await promisify(execFile)(runner, [path,mode,a.owner,a.binding,...(mode === "rollback" ? [] : [mappingFile])],
        { env: { ...process.env, PGHOST:local.hostname, PGPORT:local.port, PGUSER:decodeURIComponent(local.username),
          PGPASSWORD:decodeURIComponent(local.password), PGDATABASE:local.pathname.slice(1) } });
      return JSON.parse(stdout);
    }
    try {
      await writeFile(mappingFile, JSON.stringify(mapping));
      await client.query(`CREATE TABLE sample_listings(owner_key text,source_key uuid,entry int,seen timestamptz,
        listing text,caption text,amount numeric,active boolean)`);
      for (const [owner,source] of [[a.owner,a.feed],[a.owner,b.feed],[b.owner,a.feed]]) {
        await client.query(`INSERT INTO sample_listings VALUES ($1,$2,1,$3,'a','Desk',12,true),($1,$2,2,$3,'b','Lamp',5,false)`,
          [owner,source,late]);
      }
      await expect(run("apply",b.owner)).rejects.toThrow("unavailable");
      await expect(run("rollback",b.owner)).rejects.toThrow("unavailable");
      await expect(run("apply",a.owner,{...mapping,table:"sample_listings()"})).rejects.toThrow("identifier");
      expect(await cli("dry-run")).toEqual({matched:2,inserted:2});
      expect(await readListingPopulation(a.owner,a.binding,latest)).toEqual([]);
      expect(await cli("apply")).toEqual({matched:2,inserted:2});
      expect(await run("apply")).toEqual({matched:2,inserted:0});
      expect(await readListingPopulation(a.owner,a.binding,history)).toHaveLength(2);
      expect(await readListingPopulation(a.owner,a.binding,{...latest, filters:[{field:"available",op:"eq",value:false}]}))
        .toMatchObject([{fields:{key:"b",price:{amount:5,currency:"EUR"}}}]);
      await deliver(a,"older",early,[card("a",8)]);
      await deliver(a,"later","2026-03-03T00:00:00Z",[card("c",4)]);
      expect(await cli("rollback")).toEqual({removed:2});
      expect(await run("rollback")).toEqual({removed:0});
      const remaining = await readListingPopulation(a.owner,a.binding,latest);
      expect(remaining.map(r => r.fields.key)).toEqual(["c","a"]);
      expect(remaining[1].fields.price).toEqual({amount:8,currency:"EUR"});
      expect((await client.query("SELECT count(*)::int AS n FROM sample_listings")).rows[0].n).toBe(6);
      await deliver(a,"after-rollback","2026-03-04T00:00:00Z",[card("a",7)]);
      expect((await client.query("SELECT id FROM articles WHERE feed_id=$1",[a.feed])).rowCount).toBe(2);
    } finally { client.release(); await rm(scratch, { recursive:true, force:true }); }
  });
});
