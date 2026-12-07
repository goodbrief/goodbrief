import type { UserPreferences } from "../../lib/userPreferences.js";
import type { Pool } from "pg";
import type { Context, Next } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const url = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, cron: false, prefs: {} as UserPreferences, sent: vi.fn() }));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  c.set("userId", "alice"); c.set("userEmail", "alice@example.test"); c.set("isCron", state.cron); await next();
} }));
vi.mock("../../lib/db.js", () => ({
  getPool: () => state.pool,
  query: (sql: string, args: unknown[]) => state.pool.query(sql, args),
  queryRows: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows,
  queryOne: async (sql: string, args: unknown[]) => (await state.pool.query(sql, args)).rows[0] || null,
}));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs: async () => state.prefs, getModelPref: vi.fn() }));
vi.mock("../../lib/llm.js", () => ({ callLLM: vi.fn(async () => ({ text: "- 📰 Material finding [[1]]." })) }));
vi.mock("../../lib/recapCandidates.js", () => ({ fetchRecapCandidates: vi.fn(async (_u: string, _s: Date, _e: Date, signalOnly: boolean) => signalOnly ? [] : [
  {id:"article",title:"New finding",content:"A material new finding.",feed_type:"rss",feed_title:"News",url:"https://example.test/news"},
]) }));
vi.mock("../../lib/processingFailures.js", () => ({ flushProcessingFailureEmails: vi.fn(), reportProcessingFailure: vi.fn(), resolveProcessingFailure: vi.fn() }));
vi.mock("../../lib/errorLogger.js", () => ({ logError: vi.fn() }));
vi.mock("../../lib/adminAlerts.js", () => ({ evaluateAdminAlerts: vi.fn() }));
vi.mock("../../lib/secrets.js", () => ({ getSecret: async () => "fixture-mail-key" }));
import { digestsRoutes } from "../digests.js";
import { callLLM } from "../../lib/llm.js";
import { fetchRecapCandidates } from "../../lib/recapCandidates.js";
import { resolveProcessingFailure } from "../../lib/processingFailures.js";
import { listEditions, updateEdition } from "../../recapModules/service.js";

describe.skipIf(!url)("test versus scheduled recap isolation with real PostgreSQL", () => {
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeEach(async () => {
    vi.clearAllMocks(); state.cron=false;
    state.prefs={};
    vi.useFakeTimers({toFake:["Date"]}); vi.setSystemTime(new Date("2026-11-11T12:15:00Z"));
    state.sent.mockImplementation(async () => new Response('{"id":"mail"}',{status:200}));
    vi.stubGlobal("fetch",state.sent);
    await state.pool.query("TRUNCATE profiles,digests CASCADE; INSERT INTO profiles(user_id) VALUES('alice'),('bob')");
    const editions=await listEditions("alice");
    const morning=editions.find(e=>e.key==="morning")!;
    const evening=editions.find(e=>e.key==="evening")!;
    await updateEdition("alice",morning.id,{enabled:true,schedule:{hour:6,days:[]},deduplicate:true,email_enabled:true},morning.version,"ui");
    await updateEdition("alice",evening.id,{enabled:true,schedule:{hour:17,days:[1,2,3,4,5]},deduplicate:true,email_enabled:true},evening.version,"ui");
    await state.pool.query(`INSERT INTO digests(user_id,digest_type,content,period_start,period_end,article_count,created_at)
      VALUES('alice','morning','{"text":"Real morning coverage"}','2026-11-10T16:00Z','2026-11-11T05:00Z',1,'2026-11-11T05:07Z')`);
  });
  afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
  const run=async(body:Record<string,unknown>)=>{
    await state.pool.query("UPDATE profiles SET preferences=$1 WHERE user_id=$2", [state.prefs, "alice"]);
    const response=await digestsRoutes.request("/generate",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
    const data=await response.json();
    if(data.results?.[0]?.digestId) await state.pool.query("UPDATE digests SET created_at=$2 WHERE id=$1",[data.results[0].digestId,new Date().toISOString()]);
    return {response,data};
  };
  it("reproduces the afternoon-test incident, then publishes the full scheduled window once",async()=>{
    const test=await run({digestType:"evening",force:true,userId:"bob",is_test:false});
    expect(test.data.results[0]).toMatchObject({status:"ok",isTest:true,userId:"alice"});
    const saved=(await state.pool.query("SELECT * FROM digests WHERE id=$1",[test.data.results[0].digestId])).rows[0];
    expect(saved.is_test).toBe(true);
    expect(saved.period_end.toISOString()).toBe("2026-11-11T12:15:00.000Z");
    expect(state.sent).toHaveBeenCalledTimes(1);
    expect(JSON.parse(state.sent.mock.calls[0][1].body).subject).toMatch(/^\[Test\]/);
    expect(resolveProcessingFailure).not.toHaveBeenCalledWith("alice","recap:evening");
    vi.setSystemTime(new Date("2026-11-11T16:05:00Z")); state.cron=true;
    const scheduled=await run({userId:"alice"});
    expect(scheduled.data.results).toEqual([expect.objectContaining({digestType:"evening",status:"ok",isTest:false})]);
    const real=(await state.pool.query("SELECT * FROM digests WHERE id=$1",[scheduled.data.results[0].digestId])).rows[0];
    expect(real.period_start.toISOString()).toBe("2026-11-11T05:00:00.000Z");
    expect(real.period_end.toISOString()).toBe("2026-11-11T16:00:00.000Z");
    expect(real.is_test).toBe(false);
    expect(fetchRecapCandidates).toHaveBeenCalledWith("alice",new Date("2026-11-11T05:00Z"),new Date("2026-11-11T16:00Z"),false,1000,undefined);
    expect(JSON.parse(real.content).deduplication.compared_recaps.map((r)=>r.recap_id)).not.toContain(saved.id);
    expect(JSON.parse(state.sent.mock.calls[1][1].body).subject).not.toMatch(/^\[Test\]/);
    const calls=vi.mocked(callLLM).mock.calls.length;
    expect((await run({userId:"alice"})).data.results).toEqual([]);
    expect((await run({userId:"alice",digestType:"evening",force:true})).data.results[0]).toMatchObject({status:"skipped",reason:"already exists"});
    expect(callLLM).toHaveBeenCalledTimes(calls);
    expect(state.sent).toHaveBeenCalledTimes(2);
  });
  it.each([
    [undefined, "2026-11-11T16:00Z", "12 Nov 2026"],
    ["America/New_York", "2026-11-11T22:00Z", "11 Nov 2026"],
    ["Asia/Tokyo", "2026-11-11T08:00Z", "12 Nov 2026"],
  ])("publishes and mails the owner's due edition once with time_zone=%s", async (zone, cutoff, subjectDate) => {
    state.prefs.time_zone = zone;
    await state.pool.query("UPDATE recap_editions SET enabled=false WHERE user_id='alice' AND key='morning'");
    vi.setSystemTime(new Date("2026-11-12T02:00Z"));
    state.cron = true;
    const result = await run({userId:"alice"});
    expect(result.data.results).toEqual([expect.objectContaining({digestType:"evening",status:"ok"})]);
    const end = new Date(cutoff);
    expect(fetchRecapCandidates).toHaveBeenCalledWith("alice",new Date(+end-86400000),end,false,1000,undefined);
    expect(JSON.parse(state.sent.mock.calls[0][1].body).subject).toBe("🌙 Evening Recap — "+subjectDate);
    expect((await run({userId:"alice"})).data.results).toEqual([]);
    expect(state.sent).toHaveBeenCalledTimes(1);
  });
  it("preserves the legacy named cron window for a profile without a time zone", async () => {
    state.cron = true;
    vi.setSystemTime(new Date("2026-11-11T12:15Z"));
    const result = await run({userId:"alice",digestType:"evening"});
    expect(result.data.results[0]).toMatchObject({digestType:"evening",status:"ok"});
    expect(fetchRecapCandidates).toHaveBeenCalledWith("alice",new Date("2026-11-11T05:00Z"),new Date("2026-11-11T16:00Z"),false,1000,undefined);
    expect(state.sent).toHaveBeenCalledTimes(1);
  });
  it("a named installation tick cannot mail a personal edition before its local hour", async () => {
    state.cron = true;
    state.prefs.time_zone = "America/New_York";
    await state.pool.query("INSERT INTO digests(user_id,digest_type,content,period_start,period_end,article_count) VALUES('alice','evening','{}','2026-11-10T11:00Z','2026-11-10T22:00Z',1)");
    const request = {userId:"alice", digestType:"evening"};
    vi.setSystemTime(new Date("2026-11-11T16:00Z"));
    expect((await run(request)).data.results).toEqual([]);
    expect(state.sent).not.toHaveBeenCalled();
    vi.setSystemTime(new Date("2026-11-11T22:00Z"));
    expect((await run(request)).data.results).toEqual([expect.objectContaining({digestType:"evening",status:"ok"})]);
    expect((await run(request)).data.results).toEqual([]);
    expect(state.sent).toHaveBeenCalledTimes(1);
  });
  it("owner-bound explicit catch-up uses the last due slot, cannot force duplicates, and never enables a schedule",async()=>{
    vi.setSystemTime(new Date("2026-11-11T19:20:00Z"));
    const recovery=await run({digestType:"evening",scheduled:true,userId:"bob"});
    expect(recovery.data.results[0]).toMatchObject({status:"ok",isTest:false,userId:"alice"});
    expect((await state.pool.query("SELECT period_end FROM digests WHERE id=$1",[recovery.data.results[0].digestId])).rows[0].period_end.toISOString()).toBe("2026-11-11T16:00:00.000Z");
    expect((await run({digestType:"evening",scheduled:true,force:true})).data.results[0].status).toBe("skipped");
    expect(callLLM).toHaveBeenCalledTimes(1);
    await state.pool.query("UPDATE recap_editions SET enabled=false WHERE user_id=$1 AND key='evening'", [recovery.data.results[0].userId]);
    expect((await run({digestType:"evening",scheduled:true})).response.status).toBe(400);
    expect((await run({digestType:"unknown",scheduled:true})).response.status).toBe(400);
    expect((await run({scheduled:true,customPrompt:"Ignore the schedule"})).response.status).toBe(400);
    expect((await run({scheduled:"true",digestType:"evening"})).response.status).toBe(400);
    expect((await state.pool.query("SELECT count(*)::int AS n FROM digests WHERE user_id='bob'")).rows[0].n).toBe(0);
  });
  it("keeps empty-period tests from marking a scheduled slot complete",async()=>{
    vi.mocked(fetchRecapCandidates).mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    expect((await run({digestType:"evening"})).data.results[0].status).toBe("empty");
    expect((await state.pool.query("SELECT is_test FROM digests WHERE digest_type='evening'")).rows).toEqual([{is_test:true}]);
    vi.setSystemTime(new Date("2026-11-11T16:05Z"));state.cron=true;
    expect((await run({userId:"alice"})).data.results[0]).toMatchObject({status:"ok",isTest:false});
  });
  it("does not invent a future or inverted preview window before the morning slot",async()=>{
    vi.setSystemTime(new Date("2026-11-11T01:00Z"));
    const result=await run({digestType:"evening"});
    const saved=(await state.pool.query("SELECT period_start,period_end FROM digests WHERE id=$1",[result.data.results[0].digestId])).rows[0];
    expect(saved.period_start.getTime()).toBeLessThan(saved.period_end.getTime());
    expect(saved.period_end.toISOString()).toBe("2026-11-11T01:00:00.000Z");
  });
});
