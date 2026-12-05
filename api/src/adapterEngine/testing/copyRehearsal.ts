// Rehearsals report only synthetic table fingerprints, counts and elapsed times.
import assert from "node:assert/strict";
import type { PoolClient } from "pg";
import { latestIssueChild, listingParents } from "../persistence.js";
import { copyAdapterRecords } from "../copyRecords.js";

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
    fallbackIdentityColumn: "entry", columns: { label: "key", caption: "title" } };
  const identified = size - repeatedRows - 50; // Repeated sightings, then 50 fallback identities.
  await client.query(`CREATE TABLE IF NOT EXISTS ${table}(owner_key text,feed uuid,entry int,seen timestamptz,label text,caption text)`);
  await client.query(`INSERT INTO ${table} SELECT $1,$2,i,
    '2026-03-02T00:00:00Z'::timestamptz + CASE WHEN i > $4 THEN interval '1 day' ELSE (i % 3 - 1) * interval '1 microsecond' END,
    CASE WHEN i <= $4 THEN 'item-'||i WHEN i <= $3-50 THEN 'item-'||(i-($3-50-$4)) END,'History '||i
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
    EXCEPT SELECT r.observation_id,r.identity_key,r.observed_at,r.fields FROM ${listingParents}
      WHERE b.user_id=$1 AND b.id=$2 AND ${latestIssueChild}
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
  const replay = await copy("apply");
  assert.deepEqual(replay, { matched: size, inserted: 0 });
  assert.deepEqual(await fingerprint(), applied);
  await assert.rejects(copy("rollback", size - 1), /ceiling/);
  const rollbackStart = performance.now();
  assert.deepEqual(await copy("rollback"), { removed: size });
  const rollbackMs = Math.round(performance.now() - rollbackStart);
  const restored = await fingerprint();
  assert.deepEqual(restored, before);
  assert.deepEqual(await copy("rollback"), { removed: 0 });
  return { ...scenario, identified, fallback: heads.fallback, live: heads.live, records: applied["adapter_records"].count,
    observations: applied["adapter_record_observations"].count, applyMs, rollbackMs, replayInserts: replay.inserted,
    fingerprints: { before, applied, restored } };
}
