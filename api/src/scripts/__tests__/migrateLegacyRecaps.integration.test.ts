import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {fileURLToPath} from "node:url";
import type {Pool} from "pg";
import {describe, expect, it, vi} from "vitest";
import {useBaselineDatabase} from "../../test/baselineDatabase.js";
import {importLegacy, listEditions} from "../../recapModules/service.js";

const state = vi.hoisted(() => ({db: null as Pool}));
vi.mock("../../lib/db.js", async original => ({...await original<typeof import("../../lib/db.js")>(), getPool: () => state.db}));

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("operator migration CLI", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, pool => {state.db = pool;});
  function cli(...args: string[]) {
    return promisify(execFile)(process.execPath, ["--import", "tsx", "src/scripts/migrateLegacyRecaps.ts", ...args], {
      cwd: fileURLToPath(new URL("../../../", import.meta.url)),
      env: {...process.env, DATABASE_URL: state.db.options.connectionString},
    });
  }

  it("reviews and fences the entire owner-bound plan before recording revisions", async () => {
    const db = state.db;
    const prefs = {recaps: {sample_edition: {isCustom: true, customPrompt: "Private sample instructions."}}};
    await db.query("INSERT INTO profiles(user_id,preferences) VALUES ('existing','{}'),('first',$1),('second','{}')", [prefs]);
    await db.query("INSERT INTO recap_editions(user_id,key,label,enabled,email_enabled,deduplicate,period_mode) VALUES ('existing','sample','Existing',true,false,false,'default')");
    await db.query("INSERT INTO feeds(user_id,title,url,feed_type,extraction_config) VALUES ('first','Sample','https://example.test/','rss',$1)",
      [{recap_section: "sample_section"}]);
    const preview = async () => JSON.parse((await cli()).stdout);
    const first = await preview();
    const counts = async () => (await db.query("SELECT count(*)::int AS n FROM recap_module_revisions")).rows[0].n;
    expect(first.accounts.map(a => a.account)).toEqual(["account_1", "account_2"]);
    const summary = JSON.stringify(first);
    for (const privateValue of ["Private sample", "sample_edition", "sample_section", "existing", "https://"]) expect(summary).not.toContain(privateValue);
    expect(first.accounts[0].editions[2]).toMatchObject({key: "custom_1", has_custom_prompt: true, schedule: null});
    expect(await counts()).toBe(0);
    await expect(cli("--apply")).rejects.toMatchObject({code: 2});
    await expect(cli("--seed", "sample")).rejects.toMatchObject({code: 2});
    await expect(importLegacy("first", {dryRun: false, seed: {}})).rejects.toThrow("configured owner");
    await db.query("UPDATE profiles SET preferences=jsonb_set(preferences,'{recaps,sample_edition,customPrompt}',to_jsonb('Updated instructions.'::text)) WHERE user_id='first'");
    await expect(cli("--apply", "--plan-digest", first.plan_digest)).rejects.toMatchObject({code: 3, stdout: ""});
    expect(await counts()).toBe(0);
    const changed = await preview();
    // A settings read races the operator preview. It provisions just this profile once.
    await Promise.all([listEditions("second"), listEditions("second")]);
    await expect(cli("--apply", "--plan-digest", changed.plan_digest)).rejects.toMatchObject({code: 3});
    const reviewed = await preview();
    expect(reviewed.accounts).toHaveLength(1);
    const applied = JSON.parse((await cli("--apply", "--plan-digest", reviewed.plan_digest)).stdout);
    expect(applied).toEqual({...reviewed, mode: "apply"});
    const revisions = await counts();
    expect(revisions).toBeGreaterThan(0);
    expect((await db.query("SELECT DISTINCT actor FROM recap_module_revisions")).rows).toEqual([{actor: "migration"}]);
    expect((await db.query("SELECT count(*)::int AS n FROM recap_editions WHERE user_id='existing'")).rows[0].n).toBe(1);
    expect((await db.query("SELECT prompt_snippet FROM recap_modules m JOIN recap_editions e ON e.id=m.edition_id WHERE e.key='sample_edition' AND m.key='main'")).rows[0].prompt_snippet).toBe("Updated instructions.");
    const empty = await preview();
    expect(empty.accounts).toEqual([]);
    await cli("--apply", "--plan-digest", empty.plan_digest);
    expect(await counts()).toBe(revisions);
  }, 60_000);
});
