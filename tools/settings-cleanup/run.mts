import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { isDeepStrictEqual as equal } from "node:util";
import type { Client as PgClient } from "../../api/node_modules/@types/pg/index.d.ts";
import { image, object, parseScheduleObject, plan, type Change, type OwnerData, type Relation } from "./plan.mts";

const { Client, DatabaseError }: typeof import("../../api/node_modules/@types/pg/index.d.ts") =
  createRequire(new URL("../../api/package.json", import.meta.url))("pg");
const backup = "settings_cleanup.preferences_key_backup";
const targets = {
  "profiles.preferences":["profiles","preferences"],
  "feeds.extraction_config":["feeds","extraction_config"],
  "stories.research_config":["stories","research_config"],
  "stories.auto_enrich_schedule":["stories","auto_enrich_schedule"],
} as const;
const ddl = `CREATE SCHEMA IF NOT EXISTS settings_cleanup;
  REVOKE ALL ON SCHEMA settings_cleanup FROM PUBLIC;
  CREATE TABLE IF NOT EXISTS ${backup} (
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    key text NOT NULL, value jsonb NOT NULL, migrated_at timestamptz NOT NULL,
    PRIMARY KEY(migrated_at,user_id,key));
  CREATE TABLE IF NOT EXISTS settings_cleanup.preferences_key_review (
    user_id text NOT NULL REFERENCES public.profiles(user_id) ON DELETE CASCADE,
    key text NOT NULL, migrated_at timestamptz NOT NULL,
    PRIMARY KEY(migrated_at,user_id,key));
  REVOKE ALL ON ${backup},settings_cleanup.preferences_key_review FROM PUBLIC`;

async function ownerData(db:PgClient,owner:string,lock=false):Promise<OwnerData|null> {
  const suffix = lock ? " FOR UPDATE" : "";
  // Select migration candidates only. In particular, never select api_keys itself.
  const profile = (await db.query(`SELECT (SELECT COALESCE(jsonb_object_agg(k,v),'{}') FROM jsonb_each(preferences)
    e(k,v) WHERE k=ANY($2::text[])) || CASE WHEN jsonb_typeof(preferences->'api_keys')='object' THEN
    jsonb_build_object('api_keys',(SELECT COALESCE(jsonb_object_agg(k,CASE WHEN jsonb_typeof(v)='boolean' THEN v ELSE 'null'::jsonb END),'{}') FROM jsonb_each(preferences->'api_keys') e(k,v)
      WHERE k IN ('gemini_grounding_capable','gemini_free_tier')))
    ELSE '{}'::jsonb END AS preferences FROM public.profiles WHERE user_id=$1${suffix}`,
    [owner,["market_watchlist","market_tickers","weather","model_preferences","last_seen_digest_id","byok_only"]])).rows[0];
  if (!profile) return null;
  const feeds = (await db.query(`SELECT id, (SELECT COALESCE(jsonb_object_agg(k,v),'{}') FROM jsonb_each(
      CASE WHEN jsonb_typeof(extraction_config)='object' THEN extraction_config ELSE '{}' END) e(k,v)
      WHERE k IN ('fetch_via','fetch_via_firecrawl','frequency','schedule')) AS config FROM public.feeds WHERE user_id=$1 ORDER BY id${suffix}`,[owner])).rows;
  const stories = (await db.query(`SELECT id, auto_enrich_schedule AS schedule,
    CASE WHEN research_config ? 'max_output_tokens' THEN jsonb_build_object('max_output_tokens',research_config->'max_output_tokens')
         ELSE '{}'::jsonb END AS research FROM public.stories WHERE user_id=$1 ORDER BY id${suffix}`,[owner])).rows;
  return {preferences:profile.preferences,feeds,stories} as OwnerData;
}

async function applyImage(db:PgClient,owner:string,c:Change,down:boolean) {
  if (!Object.hasOwn(targets,c.relation)) throw new Error("Unknown backup relation");
  const [table,column]=targets[c.relation];
  const desired = down ? c.before : c.after;
  if (equal(c.before,c.after) && !c.ancestor) return;
  const args:unknown[]=[owner];
  let where="user_id=$1";
  if (table!=="profiles") { args.push(c.id); where+=" AND id=$2"; }
  let expression:string;
  if (c.relation==="stories.auto_enrich_schedule") {
    args.push(desired.value); expression="$"+args.length+"::text";
  } else {
    args.push(c.path);
    const path="$"+args.length+"::text[]";
    if (down && c.ancestor) where+=` AND ${column}#>${path}='{}'::jsonb`;
    if (desired.present) {
      args.push(JSON.stringify(desired.value));
      expression=`jsonb_set(${column},${path},$${args.length}::jsonb,true)`;
    } else expression=`${column} #- ${path}`;
  }
  await db.query(`UPDATE public.${table} SET ${column}=${expression}${table==="stories" ? ",config_version=config_version+1" : ""} WHERE ${where}`,args);
}

async function up(db:PgClient,owner:string,batch:string) {
  if ((await db.query(`SELECT 1 FROM ${backup} WHERE user_id=$1 AND migrated_at=$2 LIMIT 1`,[owner,batch])).rowCount) return [];
  const original=await ownerData(db,owner);
  if (!original) return [];
  const {changes,review}=await plan(original);
  // Generated story feeds remain a projection. Keep disagreements for owner-bound review.
  const conflicts=await db.query(`SELECT DISTINCT v.key FROM public.stories s
    JOIN public.feeds f ON f.id=s.update_feed_id AND f.user_id=s.user_id
    CROSS JOIN LATERAL (VALUES
      ('feeds.exclude_from_all',to_jsonb(NOT f.exclude_from_all),coalesce(s.research_config->'show_in_all','true'::jsonb)),
      ('feeds.include_in_recaps',to_jsonb(f.include_in_recaps),coalesce(s.research_config->'include_in_recaps','true'::jsonb))
    ) v(key,actual,expected) WHERE s.user_id=$1 AND v.actual IS DISTINCT FROM v.expected`,[owner]);
  for (const row of conflicts.rows) review.add(row.key);
  if (!changes.length && !review.size) return [];
  await db.query("BEGIN");
  try {
    if (!equal(original,await ownerData(db,owner,true))) {
      await db.query("ROLLBACK"); return [...review,"concurrent_edit"];
    }
    for (const key of review) {
      await db.query(`INSERT INTO settings_cleanup.preferences_key_review(user_id,key,migrated_at)
        VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[owner,key,batch]);
    }
    for (const c of changes) {
      const key=JSON.stringify([c.relation,c.id,c.path]);
      await db.query(`INSERT INTO ${backup}(user_id,key,value,migrated_at) VALUES($1,$2,$3,$4)`,[owner,key,
        {before_present:c.before.present,before:c.before.value,after_present:c.after.present,after:c.after.value,ancestor:!!c.ancestor},batch]);
      await applyImage(db,owner,c,false);
    }
    await db.query("COMMIT");
  } catch (e) { await db.query("ROLLBACK"); throw e; }
  return [...review];
}

async function down(db:PgClient,owner:string,batch:string) {
  await db.query("BEGIN");
  try {
    const data=await ownerData(db,owner,true);
    const rows=(await db.query(`SELECT key,value FROM ${backup} WHERE user_id=$1 AND migrated_at=$2 ORDER BY key FOR UPDATE`,[owner,batch])).rows;
    const changes:Change[]=[];
    for (const {key,value} of rows) {
      const [relation,id,path]=JSON.parse(key) as [Relation,string|null,string[]];
      const doc = relation==="profiles.preferences" ? data?.preferences :
        relation==="feeds.extraction_config" ? data?.feeds.find(f=>f.id===id)?.config :
        relation==="stories.research_config" ? data?.stories.find(s=>s.id===id)?.research :
        data?.stories.find(s=>s.id===id)?.schedule;
      const current=doc===undefined ? null : image(doc,path);
      const after={present:value.after_present,value:value.after};
      if (!current || (value.ancestor ? !object(current.value) : !equal(current,after))) {
        await db.query("ROLLBACK"); return ["rollback_conflict"];
      }
      changes.push({relation,id,path,before:{present:value.before_present,value:value.before},after,ancestor:value.ancestor});
    }
    // Remove newly created parents only after leaves, and only when still empty.
    for (const c of changes.sort((a,b)=>b.path.length-a.path.length)) await applyImage(db,owner,c,true);
    await db.query(`UPDATE ${backup} SET value=value || '{"restored":true}'::jsonb WHERE user_id=$1 AND migrated_at=$2`,[owner,batch]);
    await db.query("COMMIT");
    return [];
  } catch (e) { await db.query("ROLLBACK"); throw e; }
}

type ManifestKey = { storage: string; key: string };
type PathCount = ManifestKey & { profiles_having_key: string; profiles_non_empty: string };
const scheduleStorage = "stories.auto_enrich_schedule (serialized JSON)";

async function countPaths(db: PgClient, sql: string, manifest: ManifestKey[]) {
  const { rows } = await db.query<PathCount>(sql, [JSON.stringify(manifest), null]);
  const scheduleKeys = manifest.filter(entry => entry.storage === scheduleStorage);
  if (!scheduleKeys.length) return rows;

  // PG15 has no IS JSON predicate. Validate legacy text without DDL or changing
  // the read-only snapshot. Keep complete owners together for distinct counts.
  const scheduleTotals = new Map(rows.filter(row => row.storage === scheduleStorage).map(row => [row.key, row]));
  await db.query(`DECLARE schedule_owners NO SCROLL CURSOR FOR
    SELECT json_agg(json_build_array(id, auto_enrich_schedule)) AS schedules
    FROM public.stories WHERE auto_enrich_schedule IS NOT NULL GROUP BY user_id`);
  for (;;) {
    const page = await db.query<{ schedules: [id: string, raw: string][] }>(
      "FETCH FORWARD 32 FROM schedule_owners",
    );
    if (!page.rows.length) break;
    const objectIds: string[] = [];
    for (const { schedules } of page.rows) {
      for (const [id, raw] of schedules) {
        if (parseScheduleObject(raw)) objectIds.push(id);
      }
    }
    if (!objectIds.length) continue;
    // Bind only IDs. SQL evaluates the original values with the same path and
    // non-empty rules as JSONB columns, without rounding numbers in JavaScript.
    const counts = await db.query<PathCount>(sql, [JSON.stringify(scheduleKeys), objectIds]);
    for (const row of counts.rows) {
      const total = scheduleTotals.get(row.key)!;
      total.profiles_having_key = String(BigInt(total.profiles_having_key) + BigInt(row.profiles_having_key));
      total.profiles_non_empty = String(BigInt(total.profiles_non_empty) + BigInt(row.profiles_non_empty));
    }
  }
  return rows;
}

async function main() {
  const {values,positionals} = parseArgs({allowPositionals:true,options:{
    manifest:{type:"string"},"dry-run":{type:"boolean"},batch:{type:"string"},apply:{type:"boolean"},confirm:{type:"boolean"} }});
  const command = positionals[0] ?? "counts";
  const action = values["dry-run"] && command === "up" ? "counts" : command;
  if (positionals.length>1 || !["counts","up","down"].includes(action) ||
      (action==="counts" ? !values.manifest || values.apply || values.confirm :
       values["dry-run"] || !values.apply || !values.confirm || !values.batch || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(values.batch)))
    throw new Error("Invalid migration arguments");
  const db:PgClient=new Client(); // Standard libpq PG* variables. No URLs on the command line.
  try {
    // SCRAM can reject connect() while the authentication socket is still open.
    await db.connect();
    await db.query("SET search_path=pg_catalog,public");
    if (action==="counts") {
      const manifest=JSON.parse(await readFile(values.manifest!,"utf8")).map(({storage,key})=>({storage,key}));
      await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const sql=await readFile(new URL("counts.sql",import.meta.url),"utf8");
      for (const statement of sql.split(/;\s*(?:\n|$)/).filter(s=>s.trim())) {
        const rows = statement.includes("$1") ? await countPaths(db, statement, manifest) : (await db.query(statement)).rows;
        for (const row of rows) console.log(JSON.stringify(row));
      }
      await db.query("COMMIT"); return;
    }
    // Serialize migration runners without blocking ordinary application transactions.
    const lock=await db.query("SELECT pg_try_advisory_lock(hashtext('goodbrief-settings-cleanup')) AS acquired");
    if (!lock.rows[0].acquired) throw new Error("Migration already running");
    if (action==="up") await db.query(ddl);
    const access=await db.query(`SELECT EXISTS(SELECT FROM pg_namespace n,LATERAL aclexplode(n.nspacl) a
      WHERE n.nspname='settings_cleanup' AND a.grantee<>n.nspowner AND a.privilege_type='USAGE') AS shared`);
    if (access.rows[0].shared) throw new Error("Migration schema has shared grants");
    const ownership=await db.query(`SELECT c.relowner=current_user::regrole AND n.nspowner=current_user::regrole AS exclusive
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.oid=$1::regclass`,[backup]);
    if (!ownership.rows[0]?.exclusive) throw new Error("Use the dedicated migration owner");
    const batch=values.batch!;
    const found=(await db.query(`SELECT EXISTS(SELECT FROM ${backup} WHERE migrated_at=$1) AS present`,[batch])).rows[0].present;
    if (action==="down" && !found) throw new Error("Unknown batch");
    const counts=new Map<string,number>();
    let cursor:string|null=null;
    while (true) {
      const sql=action==="up" ? "SELECT user_id FROM public.profiles WHERE ($1::text IS NULL OR user_id>$1)" :
        `SELECT DISTINCT user_id FROM ${backup} WHERE ($1::text IS NULL OR user_id>$1) AND migrated_at=$2 AND NOT value ? 'restored'`;
      const page=(await db.query(sql+" ORDER BY user_id LIMIT 100",action==="up" ? [cursor] : [cursor,batch])).rows;
      if (!page.length) break;
      for (const {user_id} of page) {
        const review=action==="up" ? await up(db,user_id,batch) : await down(db,user_id,batch);
        for (const k of review) counts.set(k,(counts.get(k)??0)+1);
        cursor=user_id;
      }
    }
    if (action==="up") {
      const queued=await db.query(`SELECT key,count(*)::integer AS count FROM settings_cleanup.preferences_key_review
        WHERE migrated_at=$1 GROUP BY key`,[batch]);
      for (const row of queued.rows) counts.set(row.key,row.count);
    }
    for (const [key,count] of counts) console.log(JSON.stringify({review:key,owners:count}));
    if (counts.size) process.exitCode=2;
  } finally { await db.end(); }
}
main().catch((error: unknown) => {
  let diagnostic = "Error";
  if (error instanceof DatabaseError && typeof error.code === "string" && /^[0-9A-Z]{5}$/.test(error.code)) {
    diagnostic = `SQLSTATE ${error.code}`;
  } else if (error instanceof SyntaxError) {
    diagnostic = "SyntaxError";
  } else if (error instanceof TypeError) {
    diagnostic = "TypeError";
  }
  console.error(`Settings cleanup failed (${diagnostic}). Check arguments, migration role and database state.`);
  process.exitCode = 1;
});
