import type { Pool } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
const db=vi.hoisted(()=>({pool:null as Pool|null}));
vi.mock("../lib/db.js",async importOriginal=>({...await importOriginal<typeof import("../lib/db.js")>(),getPool:()=>db.pool}));
import * as svc from "./service.js";
import { validateModule } from "./validate.js";

const owner="fixture-owner",other="fixture-other";
const prose={key:"sample",title:"Sample",kind:"prose",renderer:"prose_block"} as const;
describe("configuration limits",()=>{
  it("rejects oversized snippets and unknown properties",()=>{
    expect(()=>validateModule({...prose,prompt_snippet:"a".repeat(20001)})).toThrow();
    expect(()=>validateModule({...prose,user_id:other})).toThrow();
  });
  it("rejects excess inputs and incompatible renderers",()=>{
    expect(()=>validateModule({...prose,inputs:{sources:{feed_ids:Array(501).fill("sample")}}})).toThrow();
    expect(()=>validateModule({...prose,renderer:"markets"})).toThrow();
  });
});
describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("owner-bound recap service",()=>{
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL,pool=>{db.pool=pool;});
  beforeAll(async()=>{await db.pool.query("INSERT INTO profiles(user_id) VALUES($1),($2)",[owner,other]);});
  it("rejects foreign feed bindings, cross-owner reads and a stale edit",async()=>{
    const ed=await svc.createEdition(owner,{key:"owner",label:"Sample"},"ui");
    const mod=await svc.createModule(owner,ed.id,prose,"ui");
    const feed=await db.pool.query("INSERT INTO feeds(user_id,title,url,feed_type) VALUES ($1,'Sample','https://example.test/feed','rss') RETURNING id",[other]);
    await expect(svc.bindInputs(owner,mod.id,{sources:{feed_ids:[feed.rows[0].id]},claim:"shared"},"ui")).rejects.toMatchObject({code:"validation"});
    await expect(svc.getModule(other,mod.id)).rejects.toMatchObject({code:"not_found"});
    await svc.updateModule(owner,mod.id,{title:"Changed"},mod.version,"ui");
    await expect(svc.updateModule(owner,mod.id,{title:"Stale"},mod.version,"ui")).rejects.toMatchObject({code:"conflict"});
  });
  it("reorders atomically, audits actor and rolls back order and content",async()=>{
    const ed=await svc.createEdition(owner,{key:"order",label:"Order"},"ui");
    const first=await svc.createModule(owner,ed.id,prose,"ui");
    const second=await svc.createModule(owner,ed.id,{...prose,key:"second"},"ui");
    await expect(svc.reorderModules(owner,ed.id,[second.id,second.id],"ui")).rejects.toMatchObject({code:"validation"});
    await svc.reorderModules(owner,ed.id,[second.id,first.id],"mcp:fixture");
    const [rev]=(await svc.listRevisions(owner,{editionId:ed.id})).revisions;
    expect(rev.actor).toBe("mcp:fixture");
    expect((await svc.listModules(owner,ed.id)).map(m=>m.id)).toEqual([second.id,first.id]);
    await svc.rollback(owner,rev.id,"rollback");
    expect((await svc.listModules(owner,ed.id)).map(m=>m.id)).toEqual([first.id,second.id]);
    await svc.setPromptSnippet(owner,first.id,"A revision","ui");
    const [edit]=(await svc.listRevisions(owner,{moduleId:first.id})).revisions;
    await svc.rollback(owner,edit.id,"mcp:fixture");
    expect((await svc.getModule(owner,first.id)).prompt_snippet).toBeNull();
    const deletion=await svc.deleteEdition(owner,ed.id,"ui");
    await svc.rollback(owner,deletion.id,"rollback");
    expect(await svc.listModules(owner,ed.id)).toHaveLength(2);
  });
});
