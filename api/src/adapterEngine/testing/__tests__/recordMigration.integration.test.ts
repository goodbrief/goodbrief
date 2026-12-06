import { readFileSync } from "node:fs";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { useSchemaDatabase } from "./preAdapterDatabase.js";

type Fixture = ReturnType<ReturnType<typeof useSchemaDatabase>>;
function migration(name: string, suffix: string) {
  return readFileSync(new URL("../../../../../tools/db/migrations/adapter-" + name + suffix, import.meta.url), "utf8");
}

type Catalog = Record<string, string[]>;
async function catalog({ runtimeUrl, runtime, owner }: Fixture): Promise<Catalog> {
  const url = new URL(runtimeUrl);
  url.search = "";
  const db = new Client({ connectionString: url.href });
  await db.connect();
  const q = async (sql: string) => (await db.query(sql)).rows.map(row =>
    Object.values(row).join("|").split(owner).join("fixture_owner").split(runtime).join("fixture_runtime")).sort();
  try {
    return {
      tables: await q("SELECT table_name FROM information_schema.tables WHERE table_schema='public'"),
      cols: await q(`SELECT table_name,column_name,data_type,is_nullable,coalesce(column_default,'')
        FROM information_schema.columns WHERE table_schema='public'`),
      idx: await q("SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'"),
      cons: await q(`SELECT conrelid::regclass::text, conname, pg_get_constraintdef(pg_constraint.oid)
        FROM pg_constraint WHERE connamespace='public'::regnamespace`),
      trig: await q(`SELECT tgrelid::regclass::text, tgname, pg_get_triggerdef(t.oid)
        FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND NOT tgisinternal`),
      funcs: await q(`SELECT p.proname, pg_get_functiondef(p.oid)
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'`),
      grants: await q(`SELECT table_name,grantee,privilege_type
        FROM information_schema.role_table_grants WHERE table_schema='public'`),
    };
  } finally { await db.end(); }
}

function assertUnchanged(before: Catalog, after: Catalog) {
  for (const kind of Object.keys(before) as (keyof Catalog)[]) {
    for (const row of after[kind].filter(item => !before[kind].includes(item))) {
      expect(row, kind).toMatch(/adapter_/);
    }
    expect(before[kind].every(item => after[kind].includes(item)), kind).toBe(true);
  }
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("adapter migration rehearsal", () => {
  const previous = useSchemaDatabase("previous"), current = useSchemaDatabase("current");
  it("preserves the previous catalog and A2 records, rolls back, and reproduces the fresh schema and grants", async () => {
    const fixture = previous();
    const before = await catalog(fixture), fresh = await catalog(current());
    const db = new Client({ connectionString: fixture.runtimeUrl });
    async function up(name: string) {
      const grants = ["copy-head", "listing-repin-fast"].includes(name) ? "" : migration(name, "-privileges.sql").split(':"runtime_role"').join(fixture.runtime);
      await db.query("BEGIN;\n" + migration(name, ".up.sql").replace(/^BEGIN;\n|COMMIT;\n$/g, "") + grants + "\nCOMMIT");
    }
    async function down(name: string) {
      await db.query("BEGIN;\n" + migration(name, ".down.sql").replace(/^BEGIN;\n|COMMIT;\n$/g, "") + "\nCOMMIT");
    }
    await db.connect();
    try {
      await db.query("SET ROLE " + fixture.owner);
      await up("ingestion");
      const a2 = await catalog(fixture);
      await db.query(`INSERT INTO profiles(user_id) VALUES ('fixture-reader');
        WITH feed AS (
          INSERT INTO feeds(user_id,title,url,feed_type)
          VALUES ('fixture-reader','Bulletin','https://example.org/bulletin','newsletter') RETURNING id,user_id
        ), definition AS (
          INSERT INTO adapter_definitions(user_id,name,kind) VALUES ('fixture-reader','Bulletin','newsletter') RETURNING id,user_id
        ), version AS (
          INSERT INTO adapter_definition_versions(user_id,definition_id,version,digest,definition,created_by)
          SELECT user_id,id,1,repeat('a',64),'{}',user_id FROM definition RETURNING id
        ), binding AS (
          INSERT INTO feed_adapter_bindings(user_id,feed_id,definition_version_id,mode)
          SELECT feed.user_id,feed.id,version.id,'active' FROM feed,version RETURNING id,user_id,feed_id
        )
        INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields,observed_at)
        SELECT user_id,feed_id,id,repeat('b',64),'{}','2020-01-01T12:34:56.123456Z' FROM binding`);
      await up("records");
      expect((await db.query("SELECT created_at = observed_at AS backfilled FROM adapter_records")).rows)
        .toEqual([{ backfilled: true }]);
      expect((await db.query(`INSERT INTO adapter_records(user_id,feed_id,binding_id,identity_key,fields,observed_at)
        SELECT user_id,feed_id,binding_id,repeat('c',64),fields,observed_at FROM adapter_records
        RETURNING created_at = now() AND created_at <> observed_at AS used_default`)).rows)
        .toEqual([{ used_default: true }]);
      expect((await db.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='public'
        AND indexname IN ('adapter_records_owner_page','adapter_current_binding_page') ORDER BY indexname`)).rows)
        .toEqual([
          { indexname: "adapter_current_binding_page", indexdef: expect.stringContaining("(user_id, binding_id, created_at DESC, id DESC)") },
          { indexname: "adapter_records_owner_page", indexdef: expect.stringContaining("(user_id, created_at DESC, id DESC)") },
        ]);
      await up("authoring");
      const mainCatalog = await catalog(fixture);
      await up("copy-head");
      await up("issue-copy");
      await up("listing-pages");
      await up("listing-history");
      const history = await catalog(fixture);
      await up("listing-repin-fast");
      await up("listing-repin-fast");
      const upgraded = await catalog(fixture);
      expect(upgraded).toEqual(fresh);
      assertUnchanged(before, upgraded);

      await down("listing-repin-fast");
      expect(await catalog(fixture)).toEqual(history);
      await down("listing-history");
      await down("listing-pages");
      await down("issue-copy");
      await down("copy-head");
      expect(await catalog(fixture)).toEqual(mainCatalog);
      await down("authoring");
      await down("records");
      expect(await catalog(fixture)).toEqual(a2);
      expect((await db.query(`SELECT observed_at='2020-01-01T12:34:56.123456Z' AS retained
        FROM adapter_records WHERE identity_key=repeat('b',64)`)).rows)
        .toEqual([{ retained: true }]);
      await down("ingestion");
      expect(await catalog(fixture)).toEqual(before);
      for (const name of ["ingestion", "records", "authoring", "copy-head", "issue-copy", "listing-pages", "listing-history", "listing-repin-fast"]) await up(name);
      expect(await catalog(fixture)).toEqual(fresh);
    } finally {
      await db.end();
    }
  }, 30_000);
});
