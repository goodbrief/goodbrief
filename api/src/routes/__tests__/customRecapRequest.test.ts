import type { Context, Next } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
const mocks = vi.hoisted(() => ({ rows: vi.fn(), one: vi.fn(), query: vi.fn(), publish: vi.fn() }));
vi.mock("../../lib/db.js", () => ({ queryRows: mocks.rows, queryOne: mocks.one, query: mocks.query, getPool: vi.fn() }));
vi.mock("../../lib/gemini.js", () => ({ getUserPrefs: vi.fn().mockResolvedValue({}), getModelPref: vi.fn().mockReturnValue("gemini-3.8-flash") }));
vi.mock("../../lib/processingFailures.js", () => ({ resolveProcessingFailure: vi.fn(), reportProcessingFailure: vi.fn(), flushProcessingFailureEmails: vi.fn() }));
vi.mock("../../lib/recapGeneration.js", async original => ({ ...await original<typeof import("../../lib/db.js")>(), publishRecap: mocks.publish }));
vi.mock("../../lib/recapJobs.js",()=>({isRecapJob:()=>false,dispatchRecapJob:vi.fn(async()=>true)}));
vi.mock("../../middleware/auth.js", () => ({ requireAuth: async (c: Context, next: Next) => {
  if (!c.req.header("Authorization")) return c.json({ error: "Unauthorized" }, 401);
  c.set("userId", "alice"); await next();
} }));
import { digestsRoutes } from "../digests.js";
import {getUserPrefs} from '../../lib/gemini.js';
vi.mock("../../recapModules/service.js", () => ({listEditions: async () => []}));
const app = new Hono().route("/api/digests", digestsRoutes);
const headers = { Authorization: "Bearer user", "Content-Type": "application/json" };
beforeEach(() => { vi.clearAllMocks(); mocks.rows.mockResolvedValue([]);
  mocks.one.mockImplementation(async(sql:string)=>sql.includes('RETURNING recap_generation_state')?{state:{}}:null); });
afterEach(()=>{vi.unstubAllEnvs();});
describe("custom recap HTTP boundaries", () => {
  it('retains explicit custom scope in background dispatch even without a prompt',async()=>{
    vi.stubEnv('RECAP_BACKGROUND_ENABLED','true');
    vi.mocked(getUserPrefs).mockResolvedValueOnce({model_preferences:{digest:'gemini-4-neon'}});
    mocks.one.mockImplementation(async(sql:string)=>sql.includes('RETURNING recap_generation_state')?{state:{}}:
      sql.includes("'jobRequest'")?{user_id:'alice'}:null);
    const response=await app.request('/api/digests/generate',{method:'POST',headers,body:JSON.stringify({digestType:'custom',lookbackHours:24,sourceTypes:['newsletter']})});
    expect((await response.json()).results[0]).toMatchObject({status:'queued'});
    const queued=mocks.one.mock.calls.find(([sql])=>sql.includes("'jobRequest'"))!;
    expect(JSON.parse(queued[1][3])).toMatchObject({lookbackHours:24,sourceTypes:['newsletter'],scheduled:false});
    expect(mocks.publish).not.toHaveBeenCalled();expect(mocks.rows).not.toHaveBeenCalled();
  });
  it("requires auth and a closed boolean body for read-state writes", async () => {
    const path="/api/digests/00000000-0000-4000-8000-000000000001/read";
    expect((await app.request(path,{method:"PATCH",body:'{"is_read":true}'})).status).toBe(401);
    for(const body of [{is_read:"true"},{is_read:true,userId:"bob"},{content:"replacement"},null,[]])
      expect((await app.request(path,{method:"PATCH",headers,body:JSON.stringify(body)})).status).toBe(400);
    expect(mocks.one).not.toHaveBeenCalled();
    expect((await app.request("/api/digests/bad/read",{method:"PATCH",headers,body:'{"is_read":true}'})).status).toBe(400);
  });
  it("uses valid overrides in the real generation route without changing ownership", async () => {
    const r=await app.request("/api/digests/generate",{method:"POST",headers,body:JSON.stringify({customPrompt:"Swiss tech",lookbackHours:48,sourceTypes:["newsletter"],userId:"bob"})});
    expect(r.status).toBe(200);
    const candidates=mocks.rows.mock.calls.filter(([sql])=>sql.includes("ORDER BY") && sql.includes("$6::text[]"));
    expect(candidates).toHaveLength(2);
    for (const [,args] of candidates) {
      expect(args[0]).toBe("alice");expect(args[5]).toEqual(["newsletter"]);
      expect(new Date(args[2]).getTime()-new Date(args[1]).getTime()).toBe(48*3600000);
    }
    expect(mocks.publish).toHaveBeenCalledWith(expect.objectContaining({userId:"alice",type:"custom",customPrompt:"Swiss tech"}),expect.objectContaining({userId:'alice',type:'custom'}));
    expect(JSON.parse(mocks.publish.mock.calls[0][0].content).custom_options).toEqual({lookbackHours:48,sourceTypes:["newsletter"]});
  });
  it("validates overrides before database/provider work and still requires auth", async () => {
    expect((await app.request("/api/digests/generate", { method: "POST", body: "{}" })).status).toBe(401);
    for (const body of [{ customPrompt: "Focus", lookbackHours: 721 }, { customPrompt: "Focus", sourceTypes: ["private"] }, { digestType: "morning", lookbackHours: 24 },{workerToken:'untrusted'},{workerGenerationAt:'2026-01-01'}]) {
      expect((await app.request("/api/digests/generate", { method: "POST", headers, body: JSON.stringify(body) })).status).toBe(400);
    }
    expect(mocks.rows).not.toHaveBeenCalled(); expect(mocks.one).not.toHaveBeenCalled();
  });
  it("filters recap kinds owner-bound and before the page limit", async () => {
    const r = await app.request("/api/digests?kind=episodes&limit=3", { headers });
    expect(r.status).toBe(200);
    const [sql, args] = mocks.rows.mock.calls[0];
    expect(sql).toContain("user_id = $1"); expect(sql).toContain("digest_type=ANY($2::text[])");
    expect(args).toEqual(["alice", ["youtube_episode", "podcast_episode"], 3]);
    expect((await app.request("/api/digests?kind=bad", { headers })).status).toBe(400);
  });
});
