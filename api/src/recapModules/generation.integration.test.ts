import type { Pool } from "pg";
import type { Context, Next } from "hono";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
const state=vi.hoisted(()=>({db:null as Pool|null, call:vi.fn(async()=>({text:"A sample finding [[1]]."}))}));
vi.mock("../middleware/auth.js",()=>({requireAuth:async(c:Context,next:Next)=>{c.set("userId","fixture-owner");c.set("isCron",false);await next();}}));
vi.mock("../lib/db.js",()=>({
  getPool:()=>state.db,
  query:(sql:string,params:unknown[])=>state.db.query(sql,params),
  queryRows:async(sql:string,params:unknown[])=>(await state.db.query(sql,params)).rows,
  queryOne:async(sql:string,params:unknown[])=>(await state.db.query(sql,params)).rows[0]??null,
}));
vi.mock("../lib/llm.js",()=>({callLLM:state.call}));
vi.mock("../lib/gemini.js",()=>({getUserPrefs:async()=>({time_zone:"UTC"})}));
vi.mock("../lib/processingFailures.js",()=>({reportProcessingFailure:vi.fn(),resolveProcessingFailure:vi.fn(),flushProcessingFailureEmails:vi.fn()}));
import {digestsRoutes} from "../routes/digests.js";
import {recapModulesRoutes} from "../routes/recapModules.js";

const post=(path:string,data:unknown)=>recapModulesRoutes.request(path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});
describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("HTTP editing through preview and generation",()=>{
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL,db=>{state.db=db;});
  afterAll(() => vi.useRealTimers());
  beforeAll(async()=>{
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-11T08:00:00Z") });
    await state.db.query("INSERT INTO profiles(user_id,preferences) VALUES ('fixture-owner','{}')");
    await state.db.query("INSERT INTO feeds(user_id,feed_type,title,url) VALUES('fixture-owner','rss','Sample','https://example.test/sample')");
    await state.db.query(`INSERT INTO articles(user_id,feed_id,title,url,created_at,published_at,excerpt)
      SELECT user_id,id,'Sample update','https://example.test/story',$1,$1,'A finding' FROM feeds`, ["2026-11-11T06:00:00Z"]);
  });
  it("provisions default editions idempotently, previews without side effects and publishes an atomic snapshot",async()=>{
    expect((await post("/import-legacy",{dry_run:true})).status).toBe(404);
    const count=async(table:"recap_editions"|"recap_module_revisions"|"digests")=>(await state.db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    expect(await count("recap_editions")).toBe(0);
    const firstList=await recapModulesRoutes.request("/editions");
    expect(firstList.status).toBe(200);
    const editions=await firstList.json();
    expect(editions.map((e:{key:string})=>e.key)).toEqual(["evening","morning"]);
    const auditor=await count("recap_module_revisions");
    expect((await recapModulesRoutes.request("/editions")).status).toBe(200);
    expect(await count("recap_module_revisions")).toBe(auditor);
    const edition=editions.find((e:{key:string})=>e.key==="morning");
    const addDisabledMarkets=await post("/editions/"+edition.id+"/modules",{
      key:"markets",title:"Markets",kind:"data_widget",renderer:"markets",placement:"after_body",enabled:false,
      widget_config:{selection:"explicit",tickers:[{symbol:"SMP",label:"Sample"}]},
    });
    expect(addDisabledMarkets.status).toBe(201);
    const module=(await state.db.query("SELECT id,version FROM recap_modules WHERE edition_id=$1 AND key='main'",[edition.id])).rows[0];
    const patch=await recapModulesRoutes.request("/modules/"+module.id,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({expected_version:module.version,prompt_snippet:"Edition body"})});
    expect(patch.status).toBe(200);
    const preview=await post("/editions/"+edition.id+"/preview",{});
    expect(preview.status).toBe(200);
    expect((await preview.json()).system_prompt).toContain("Edition body");
    expect(state.call).not.toHaveBeenCalled();
    expect(await count("digests")).toBe(0);
    const generate=()=>digestsRoutes.request("/generate",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({digestType:"morning",force:true})});
    expect((await generate()).status).toBe(200);
    const saved=await state.db.query("SELECT modules_snapshot FROM digests WHERE user_id='fixture-owner'");
    expect(saved.rows[0]?.modules_snapshot).toContainEqual({id:module.id,version:2,key:"main"});
    expect(saved.rows[0]?.modules_snapshot).not.toContainEqual(expect.objectContaining({key:"markets"}));
    vi.stubEnv("RECAP_MODULES","off");
    try {
      await generate();
      expect((await state.db.query("SELECT count(*)::int AS n FROM digests WHERE modules_snapshot IS NULL")).rows[0].n).toBe(0);
    }finally{vi.unstubAllEnvs();}
  });
});
