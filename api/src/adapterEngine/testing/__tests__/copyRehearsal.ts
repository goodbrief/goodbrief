// Rehearsals report only synthetic table fingerprints, counts and elapsed times.
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { executeReadTool } from "../../../lib/mcpReadTools.js";
import { latestIssueRecord, listingRecordParents } from "../../listingHistory.js";
import { timeWindows } from "../../listing/types.js";
import { listingApp } from "./listingReaderFixture.js";
import { copyAdapterRecords } from "../../copyRecords.js";

export interface CopyScenario {
  mode: "item" | "issue";
  size: number;
  overlappingLive: number;
  repeatedRows: number;
}

export async function rehearseHistoryCopy(client: PoolClient, source: { owner: string; feed: string; binding: string }, scenario: CopyScenario) {
  const { mode, size, overlappingLive, repeatedRows } = scenario;
  const { owner, feed, binding } = source;
  const issue = mode === "issue";
  const table = `rehearsal_${size}_${overlappingLive}`;
  const mapping = { table, ownerColumn: "owner_key", feedColumn: "feed", idColumn: "entry", dateColumn: "seen",
    fallbackIdentityColumn: "entry", columns: { label: "key", caption: "title", listed: "listed" } };
  const identified = size - repeatedRows - 50; // Repeated sightings, then 50 fallback identities.
  await client.query(`CREATE TABLE IF NOT EXISTS ${table}(owner_key text,feed uuid,entry int,seen timestamptz,label text,caption text,listed date)`);
  await client.query(`INSERT INTO ${table} SELECT $1,$2,i,
    '2026-03-02T00:00:00Z'::timestamptz + CASE WHEN i > $4 THEN interval '1 day' ELSE (i % 3 - 1) * interval '1 microsecond' END,
    CASE WHEN i <= $4 THEN 'item-'||i WHEN i <= $3-50 THEN 'item-'||(i-($3-50-$4)) END,'History '||i,current_date - i % 900
    FROM generate_series(1,$3::int) i`, [owner, feed, size, identified]);
  const copy = (mode: "dry-run" | "apply" | "rollback", limit = size) => copyAdapterRecords(client, owner, binding, mode, mapping, limit);
  async function fingerprint() {
    const result: Record<string, { count: number; digest: string }> = {};
    for (const [name, order] of [["adapter_records", "id"], ["adapter_record_observations", "id"],
      ["adapter_record_values", "observation_id,field_name"], ["articles", "id"], ["adapter_issue_copy_children", "record_id"]]) {
      const scope = name === "articles" ? "feed_id" : "binding_id";
      const { rows: [row] } = await client.query(`SELECT count(*)::int AS count,
        md5(string_agg(md5(to_jsonb(t)::text),'' ORDER BY ${order})) AS digest FROM ${name} t
        WHERE user_id=$1 AND ${scope}=$2`, [owner, name === "articles" ? feed : binding]);
      result[name] = row;
    }
    return result;
  }
  const before = await fingerprint();
  assert.equal(before["adapter_records"].count, 300);
  assert.equal(before["articles"].count, issue ? 6 : 300);
  assert.deepEqual(await copy("dry-run"), { matched: size, inserted: size });
  assert.deepEqual(await fingerprint(), before);
  const app = listingApp(owner);
  const route = "/records/listings/" + binding;
  const initial = await app.request(route);
  assert.equal(initial.status, 200);
  const validator = initial.headers.get("ETag");
  assert.ok(validator);
  const conditional = (etag: string, path = route) => app.request(path, { headers: { "If-None-Match": etag } });
  assert.equal((await conditional(validator)).status, 304);
  const statsRoute = route + "/statistics";
  const initialStats = await app.request(statsRoute);
  assert.equal(initialStats.status, 200);
  const statsValidator = initialStats.headers.get("ETag");
  assert.ok(statsValidator);
  assert.equal((await conditional(statsValidator, statsRoute)).status, 304);
  const start = performance.now();
  assert.deepEqual(await copy("apply"), { matched: size, inserted: size });
  const applyMs = Math.round(performance.now() - start);
  const applied = await fingerprint();
  assert.deepEqual(applied["articles"], before["articles"]);
  assert.equal(applied["adapter_records"].count, identified + 50 + (300 - overlappingLive));
  assert.equal(applied["adapter_record_observations"].count, size + 300);
  // Compare every projected pointer and snapshot with an independently ranked history.
  const { rows: [heads] } = await client.query(`WITH ranked AS MATERIALIZED (
    SELECT DISTINCT ON (identity_key) id,identity_key,observed_at,fields || coalesce(resolution,'{}') AS fields,copied
    FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2
    ORDER BY identity_key,observed_at DESC,copied,card_index DESC,observation_key DESC
  ), incorrect AS (
    SELECT id,identity_key,observed_at,fields FROM ranked
    EXCEPT SELECT coalesce(r.copy_observation_id,live.id),coalesce(live.identity_key,r.identity_key),r.observed_at,r.fields
    FROM ${listingRecordParents}
    LEFT JOIN adapter_record_observations live ON live.current_record_id=r.id AND live.user_id=r.user_id AND live.binding_id=r.binding_id
      WHERE b.user_id=$1 AND b.id=$2 AND ${latestIssueRecord}
  ) SELECT (SELECT count(*)::int FROM incorrect) AS incorrect, count(*) FILTER (WHERE NOT copied)::int AS live,
      count(*) FILTER (WHERE copied AND NOT (fields ? 'key') AND fields->>'$canonicalUrl'='')::int AS fallback FROM ranked`,
    [owner, binding]);
  // Among overlaps, only source rows 2, 5, 8, ... are newer than the live delivery.
  assert.deepEqual(heads, { incorrect: 0, live: 300 - Math.floor((overlappingLive + 1) / 3), fallback: 50 });
  if (issue) {
    assert.equal(applied.adapter_issue_copy_children.count, overlappingLive);
    const children = await client.query(`SELECT md5(string_agg(md5(to_jsonb(r)::text),'' ORDER BY id)) AS digest
      FROM adapter_records r WHERE user_id=$1 AND binding_id=$2 AND article_id IS NOT NULL`, [owner, binding]);
    assert.equal(children.rows[0].digest, before.adapter_records.digest);
  }
  const changed = await conditional(validator);
  assert.equal(changed.status, 200);
  const changedTag = changed.headers.get("ETag");
  assert.ok(changedTag && changedTag !== validator);
  const total = applied.adapter_records.count;
  const firstPage = await changed.json();
  assert.equal(firstPage.total, total);
  const firstTitles = new Set(firstPage.cards.map(card => card.title));
  const changedStats = await conditional(statsValidator, statsRoute);
  assert.equal(changedStats.status, 200);
  assert.notEqual(changedStats.headers.get("ETag"), statsValidator);
  assert.equal((await changedStats.json())[0].values[0].value, total);
  const timings: Record<string, { p50: number; p95: number }> = {};
  async function measure(label: string, run: () => Promise<void>, clearCache = false) {
    const samples: number[] = [];
    const repeats = process.env.COPY_PERF === "1" && size === 9327 && overlappingLive === 300 ? 20 : 1;
    for (let i = 0; i < repeats; i++) {
      if (clearCache) await client.query("DELETE FROM adapter_view_cache WHERE user_id=$1 AND binding_id=$2", [owner, binding]);
      const t = performance.now();
      await run();
      samples.push(performance.now() - t);
    }
    samples.sort((a, b) => a - b);
    const percentile = (p: number) => +samples[Math.ceil(samples.length * p) - 1].toFixed(1);
    timings[label] = { p50: percentile(0.5), p95: percentile(0.95) };
  }
  async function get(state: object, statistics = false) {
    const response = await app.request(route + (statistics ? "/statistics" : "") + "?state=" + encodeURIComponent(JSON.stringify(state)));
    assert.equal(response.status, 200);
    return response.json();
  }
  const historyHeads = total - heads.live;
  // Run the broad exact count before refreshing any database planner statistics.
  await measure("MCP exact total", async () => {
    const result = await executeReadTool(owner, new Set(["articles:read"]), "list_library_records",
      { collection: "adapter_record", feed_id: feed, query: "History", include_total: true, limit: 2 });
    assert.equal(result.total_count, historyHeads);
    assert.equal(result.records.length, 2);
  });
  await measure("first page", async () => {
    const page = await get({});
    assert.equal(page.total, total);
    assert.equal(page.cards.length, 50);
  }, true);
  const last = Math.ceil(total / 50);
  await measure("last page", async () => {
    const page = await get({ page: last });
    assert.equal(page.page, last);
    assert.equal(page.cards.length, total - (last - 1) * 50);
    assert.ok(page.cards.every(card => !firstTitles.has(card.title)));
  }, true);
  await measure("filtered sorted page", async () => {
    const page = await get({ filters: { title: "History" }, sort: { field: "title", direction: "asc" } });
    assert.equal(page.total, historyHeads);
    const titles = page.cards.map(card => card.title);
    assert.deepEqual(titles, [...titles].sort());
  }, true);
  for (const period of timeWindows) {
    const months = Number(period.match(/\d+/)?.[0] ?? 0);
    const { rows: [expected] } = await client.query(`WITH winners AS (
      SELECT DISTINCT ON (identity_key) fields FROM adapter_record_observations WHERE user_id=$1 AND binding_id=$2
      ORDER BY identity_key,observed_at DESC,copied,card_index DESC,observation_key DESC
    ) SELECT count(*)::int AS n FROM winners WHERE $3::int=0 OR coalesce((fields->>'listed')::date,current_date)
      >= current_date-make_interval(months => $3)`, [owner, binding, months]);
    await measure("statistics " + period, async () => {
      const [block] = await get({ filters: { period } }, true);
      assert.equal(block.values[0].value, expected.n);
    }, true);
  }
  await get({});
  await measure("cached 304", async () => { assert.equal((await conditional(changedTag)).status, 304); });
  const replay = await copy("apply");
  assert.deepEqual(replay, { matched: size, inserted: 0 });
  assert.deepEqual(await fingerprint(), applied);
  await assert.rejects(copy("rollback", size - 1), /ceiling/);
  const rollbackStart = performance.now();
  assert.deepEqual(await copy("rollback"), { removed: size });
  const rollbackMs = Math.round(performance.now() - rollbackStart);
  const restored = await fingerprint();
  assert.deepEqual(restored, before);
  const afterRollback = await conditional(changedTag);
  assert.equal(afterRollback.status, 200);
  assert.equal((await afterRollback.json()).total, before.adapter_records.count);
  assert.deepEqual(await copy("rollback"), { removed: 0 });
  return { ...scenario, identified, fallback: heads.fallback, live: heads.live, records: applied["adapter_records"].count,
    observations: applied["adapter_record_observations"].count, applyMs, rollbackMs, replayInserts: replay.inserted,
    timings, fingerprints: { before, applied, restored } };
}
