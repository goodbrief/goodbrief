import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { useDisposableDatabase } from "../../test/baselineDatabase.js";

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("settings cleanup CLI on a disposable baseline",()=>{
  const root=fileURLToPath(new URL("../../../../",import.meta.url));
  const owner="fixture-owner";
  const batch="2026-01-10T10:15:00Z";
  let db:Pool;
  let url:URL;
  useDisposableDatabase(process.env.MCP_TEST_DATABASE_URL,async(pool,connection)=>{
    db=pool; url=connection;
    const baseline=readFileSync(join(root,"tools/dev/schema.sql"),"utf8").replace(/^\\(?:un)?restrict [a-zA-Z0-9]+$/gm,"");
    await db.query(baseline+"\nRESET ALL;");
  });
  const exec = promisify(execFile);
  const script = join(root, "tools/settings-cleanup/run.mts");
  function run(args: string[], { authenticate = true, readOnly = false } = {}) {
    // Only pass the disposable database connection to the operator process.
    const env = {
      PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port,
      PGDATABASE: url.pathname.slice(1),
      ...(readOnly ? { PGOPTIONS: "-c default_transaction_read_only=on" } : {}),
      PGUSER: authenticate ? decodeURIComponent(url.username) : "absent_fixture_role",
      ...(authenticate && url.password ? { PGPASSWORD: decodeURIComponent(url.password) } : {}),
    };
    return exec(process.execPath, ["--import", "tsx", script, ...args], {
      cwd: join(root, "api"), env, timeout: 25_000, encoding: "utf8",
    });
  }
  const apply = (action: string) => run([action, "--batch", batch, "--apply", "--confirm"]);
  const saved=async()=>(await db.query("SELECT preferences FROM profiles WHERE user_id=$1",[owner])).rows[0].preferences;
  it("rejects unconfirmed writes before creating the journal",async()=>{
    await expect(run(["up", "--batch", batch, "--apply"])).rejects.toMatchObject({ code: 1 });
    expect((await db.query("SELECT to_regclass('settings_cleanup.preferences_key_backup') AS journal")).rows[0].journal).toBeNull();
  });
  it("closes its connection when database authentication fails", async () => {
    await expect(run(["down", "--batch", batch, "--apply", "--confirm"], { authenticate: false })).rejects.toMatchObject({
      code: 1, signal: null, killed: false, stdout: "",
      // With SCRAM the client rejects the missing password. With trust the
      // server rejects the absent role before opening a session.
      stderr: expect.stringMatching(/^Settings cleanup failed \((?:Error|SQLSTATE 28000|SQLSTATE 28P01)\)\. Check arguments, migration role and database state\.\n$/),
    });
  });
  it("counts dynamic leaves, explicit null, false and zero without printing profile values",async()=>{
    await db.query("INSERT INTO profiles(user_id,preferences) VALUES($1,$2)",["fixture-counts",{
      recaps:{a:{enabled:false},b:{enabled:false}},weather:{locations:[{lat:0},{lat:null}]},last_seen_digest_id:null}]);
    const dir=mkdtempSync(join(tmpdir(),"settings-manifest-"));
    try {
      const path=join(dir,"manifest.json");
      writeFileSync(path,JSON.stringify(["recaps.*.enabled","weather.locations.[].lat","last_seen_digest_id"].map(key=>({key,storage:"profiles.preferences"}))));
      const result = await run(["up", "--dry-run", "--manifest", path]);
      const rows=result.stdout.trim().split("\n").map(line=>JSON.parse(line));
      for (const key of ["recaps.*.enabled","weather.locations.[].lat","last_seen_digest_id"])
        expect(rows).toContainEqual({storage:"profiles.preferences",key,profiles_having_key:"1",profiles_non_empty:key==="last_seen_digest_id"?"0":"1"});
      expect(result.stdout).not.toContain("fixture-counts");
    } finally { rmSync(dir,{recursive:true}); }
  });
  it("round-trips typed columns and missing parents, skips collisions and fences the whole owner",async()=>{
    const preferences={market_tickers:[],last_seen_digest_id:null,byok_only:false,
      model_preferences:{recap_signal_filter:"old"},custom_prompts:{recap_signal_filter:"keep"},
      api_keys:{gemini:"sentinel-private",gemini_grounding_capable:false},
      weather:{city:"Example",lat:0,lon:0,activeLocationId:"local",cache:{time:0}},dismissed_digests:{sample:true}};
    const schedule='{ "frequency":"weekly", "day_of_week":0, "day_of_month":1 }';
    const config={schedule:"weekly",fetch_via_firecrawl:true};
    await db.query("INSERT INTO profiles(user_id,preferences) VALUES($1,$2)",[owner,preferences]);
    await db.query("INSERT INTO feeds(user_id,title,url,extraction_config) VALUES($1,'Sample','https://example.com/sample',$2)",[owner,config]);
    await db.query("INSERT INTO stories(user_id,name,auto_enrich_schedule,research_config) VALUES($1,'Sample',$2,'{\"max_output_tokens\":8,\"other\":true}')",[owner,schedule]);
    await db.query("INSERT INTO profiles(user_id,preferences) VALUES($1,$2)",["fixture-collision",{market_tickers:[{symbol:"ONE",label:"One"}],market_watchlist:{tickers:[]}}]);
    await expect(apply("up")).rejects.toMatchObject({ code: 2, stdout: expect.stringContaining('"review":"market_tickers"') });
    expect((await db.query("SELECT key FROM settings_cleanup.preferences_key_review WHERE user_id=$1",["fixture-collision"])).rows).toEqual([{key:"market_tickers"}]);
    expect(await saved()).toMatchObject({api_keys:{gemini_free_tier:true},weather:{locations:[{lat:0,lon:0,id:"local"}]},market_watchlist:{tickers:[]}});
    expect(await saved()).not.toHaveProperty("last_seen_digest_id");
    expect((await db.query("SELECT research_config FROM stories WHERE user_id=$1",[owner])).rows[0].research_config).toEqual({other:true});
    const entries=async()=>(await db.query("SELECT key,value FROM settings_cleanup.preferences_key_backup WHERE user_id=$1 ORDER BY key",[owner])).rows;
    const first=await entries();
    expect(first.length).toBeGreaterThan(10);
    expect(JSON.stringify(first)).not.toContain("sentinel-private");
    await expect(apply("up")).rejects.toMatchObject({ code: 2 });
    expect(await entries()).toEqual(first);
    await db.query("UPDATE feeds SET extraction_config=extraction_config || '{\"frequency\":\"daily\"}' WHERE user_id=$1",[owner]);
    await expect(apply("down")).rejects.toMatchObject({ code: 2 });
    expect(await saved()).not.toHaveProperty("last_seen_digest_id");
    await db.query("UPDATE feeds SET extraction_config=extraction_config || '{\"frequency\":\"weekly\"}' WHERE user_id=$1",[owner]);
    await apply("down");
    expect(await saved()).toEqual(preferences);
    expect((await db.query("SELECT extraction_config FROM feeds WHERE user_id=$1",[owner])).rows[0].extraction_config).toEqual(config);
    expect((await db.query("SELECT auto_enrich_schedule FROM stories WHERE user_id=$1",[owner])).rows[0].auto_enrich_schedule).toBe(schedule);
    expect((await db.query("SELECT research_config FROM stories WHERE user_id=$1",[owner])).rows[0].research_config).toEqual({other:true,max_output_tokens:8});
    await apply("down");
  },30000);

  it("counts only object schedules once per owner across pages in a read-only session", async () => {
    const storage = "stories.auto_enrich_schedule (serialized JSON)";
    await db.query(`INSERT INTO profiles(user_id, preferences)
      SELECT 'schedule-fixture-' || n, '{"sample_setting":false}'::jsonb FROM generate_series(1, 34) n`);
    const schedules = [
      '{"hour":0}', '{"hour":null}', '{"hour":false}', '{invalid', 'weekly',
      '[{"hour":1}]', '"weekly"', 'null', '42',
    ];
    await db.query(`INSERT INTO stories(user_id, name, auto_enrich_schedule)
      SELECT 'schedule-fixture-' || n, 'Sample', raw
      FROM generate_series(1, 33) n CROSS JOIN unnest($1::text[]) AS s(raw)`, [schedules]);
    await db.query(`INSERT INTO stories(user_id, name, auto_enrich_schedule)
      VALUES ('schedule-fixture-34', 'Sample', '{"hour":null}')`);
    const dir = mkdtempSync(join(tmpdir(), "settings-manifest-"));
    try {
      const path = join(dir, "manifest.json");
      const preference = { storage: "profiles.preferences", key: "sample_setting" };
      writeFileSync(path, JSON.stringify([{ storage, key: "hour" }, { storage, key: "missing" }, preference]));
      const result = await run(["counts", "--manifest", path], { readOnly: true });
      const rows = result.stdout.trim().split("\n").map(line => JSON.parse(line));
      expect(rows).toContainEqual({ ...preference, profiles_having_key: "34", profiles_non_empty: "34" });
      expect(rows).toContainEqual({ storage, key: "hour", profiles_having_key: "34", profiles_non_empty: "33" });
      expect(rows).toContainEqual({ storage, key: "missing", profiles_having_key: "0", profiles_non_empty: "0" });
      expect(result.stdout).not.toContain("schedule-fixture");
      expect(result.stderr).toBe("");
    } finally { rmSync(dir, { recursive: true }); }
  });

  it("reports a database error by SQLSTATE without printing the rejected input", async () => {
    const dir = mkdtempSync(join(tmpdir(), "settings-manifest-"));
    try {
      const path = join(dir, "manifest.json");
      writeFileSync(path, JSON.stringify([{ storage: "profiles.preferences", key: "sample\u0000value" }]));
      await expect(run(["counts", "--manifest", path])).rejects.toMatchObject({
        code: 1, stdout: "",
        stderr: "Settings cleanup failed (SQLSTATE 22P05). Check arguments, migration role and database state.\n",
      });
    } finally { rmSync(dir, { recursive: true }); }
  });
});
