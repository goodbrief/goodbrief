import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const databaseUrl = process.env.MCP_TEST_DATABASE_URL;
const state = vi.hoisted(() => ({ pool: null as Pool | null, key:vi.fn(), built:vi.fn() }));
vi.mock("../db.js", () => ({
  query:(sql:string,args:unknown[]) => state.pool.query(sql,args),
  queryOne:async(sql:string,args:unknown[]) => (await state.pool.query(sql,args)).rows[0] || null,
  queryRows:async(sql:string,args:unknown[]) => (await state.pool.query(sql,args)).rows,
}));
vi.mock("../xCredentials.js", () => ({ resolveUserXBearerToken:state.key }));
vi.mock("../../feeds/adapters/x.js", () => ({ buildXStoryPostsContent:state.built }));
import { readXUsage, withXWork, xFetch, xObjectCounts, xWorkFence } from "../xUsage.js";
import { loadXStoryPosts } from "../xStoryPosts.js";
const id = (n:number) => `00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;

describe("X returned-object counting", () => {
  it("counts reference posts/authors/media without double counting IDs in one response", () => {
    expect(xObjectCounts("timeline",{ data:[{id:"1"}],includes:{ tweets:[{id:"1"},{id:"2"}],users:[{id:"u"},{id:"u"}],media:[{media_key:"m"}] } }))
      .toEqual({news:0,posts:2,users:1,media:1});
    expect(xObjectCounts("news_lookup",{data:{id:"news"}})).toEqual({news:1,posts:0,users:0,media:0});
    expect(xObjectCounts("user_lookup",{data:[{id:"u"},{id:"v"}]}).users).toBe(2);
  });
});

describe.skipIf(!databaseUrl)("X usage and work with real isolated PostgreSQL", () => {
  useBaselineDatabase(databaseUrl, db => { state.pool = db; });
  beforeAll(async () => {
    await state.pool.query(`INSERT INTO profiles(user_id) VALUES('alice'),('bob')`);
    await state.pool.query(`INSERT INTO feeds(id,user_id,title,url) VALUES($1,'alice','Alice source','x://test'),($2,'bob','Bob source','x://test')`,[id(1),id(2)]);
    state.key.mockResolvedValue("test-only");
  });
  afterAll(() => vi.unstubAllGlobals());

  it("counts requests/objects, aggregates by owner, and never stores query text or tokens", async () => {
    vi.stubGlobal("fetch",vi.fn(async()=>new Response(JSON.stringify({data:[{id:"11"},{id:"12"}]}))));
    await xFetch("https://api.x.com/2/news/search?query=private-topic","secret-not-stored",{userId:"alice",feedId:id(1),operation:"news_search"});
    const result = await readXUsage("alice");
    expect(result.rows).toEqual([expect.objectContaining({requests:1,news:2,feed_id:id(1),title:"Alice source"})]);
    expect((await readXUsage("bob")).rows).toEqual([]);
    expect((await readXUsage("bob",30,id(1))).rows).toEqual([]);
    const stored = JSON.stringify((await state.pool.query("SELECT * FROM x_api_usage_daily")).rows);
    expect(stored).not.toMatch(/private-topic|secret-not-stored|Authorization/);
    expect(result.accounting).toContain("not unique billable units");
  });
  it("rejects foreign source attribution and fails before any paid request", async () => {
    const network=vi.fn();vi.stubGlobal("fetch",network);
    await expect(xFetch("https://api.x.com/2/tweets?ids=1","test-only",{userId:"bob",feedId:id(1),operation:"posts_lookup"})).rejects.toThrow("source is unavailable");
    expect(network).not.toHaveBeenCalled();
    await expect(xFetch("https://evil.example/2/tweets","test-only",{userId:"alice",operation:"posts_lookup"})).rejects.toThrow("Unsupported");
  });
  it("records failed provider and network attempts without treating them as returned objects", async () => {
    vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(new Response("denied",{status:402})).mockRejectedValueOnce(new Error("private provider message")));
    expect((await xFetch("https://api.x.com/2/tweets?ids=1","test-only",{userId:"alice",operation:"posts_lookup"})).status).toBe(402);
    await expect(xFetch("https://api.x.com/2/tweets?ids=1","test-only",{userId:"alice",operation:"posts_lookup"})).rejects.toThrow("did not complete");
    expect((await readXUsage("alice")).rows.find((r)=>r.operation==="posts_lookup")).toMatchObject({requests:2,failures:2,posts:0});
  });
  it("serializes same-owner work, not different owners, and cleans up after failure", async () => {
    const result=await withXWork("alice","same",async lease=>{
      await lease.renew();
      expect(await withXWork("alice","same",async()=>"duplicate")).toBeNull();
      expect(await withXWork("bob","same",async()=>"independent")).toBe("independent");
      return "done";
    });
    expect(result).toBe("done");
    await expect(withXWork("alice","fails",async()=>{throw new Error("test");})).rejects.toThrow("test");
    expect((await state.pool.query("SELECT * FROM x_api_work")).rows).toEqual([]);
  });
  it("fences a stale worker after expiry and replacement",async()=>{
    await expect(withXWork("alice","stale",async lease=>{
      await state.pool.query("UPDATE x_api_work SET expires_at=now()-interval '1 second' WHERE user_id='alice' AND work_key='stale'");
      expect(await withXWork("alice","stale",async()=>"replacement")).toBe("replacement");
      await lease.renew();
    })).rejects.toThrow("lease expired");
    await withXWork("alice","write-fence",async lease=>{
      await state.pool.query("UPDATE x_api_work SET expires_at=now()-interval '1 second' WHERE user_id='alice' AND work_key='write-fence'");
      const params:unknown[]=[id(1)];const fence=xWorkFence(lease,params);
      const result=await state.pool.query(`UPDATE feeds SET title='stale overwrite' WHERE id=$1 AND ${fence}`,params);
      expect(result.rowCount).toBe(0);
    });
  });
  it("returns cached post cards without a key or any provider call",async()=>{
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,title,url,excerpt,content,content_source) VALUES($1,'alice',$2,'News','https://x.com/i/news/42','Summary','<h3>Posts behind this story</h3>Cached','web')`,[id(10),id(1)]);
    state.key.mockClear();state.built.mockClear();
    expect(await loadXStoryPosts("alice",id(10))).toMatchObject({cached:true,content:"<h3>Posts behind this story</h3>Cached"});
    expect(state.key).not.toHaveBeenCalled();expect(state.built).not.toHaveBeenCalled();
    await expect(loadXStoryPosts("bob",id(10))).rejects.toMatchObject({status:404});
  });
  it("uses saved post IDs instead of buying a News lookup again and saves reusable cards",async()=>{
    await state.pool.query(`INSERT INTO articles(id,user_id,feed_id,title,url,excerpt,content,content_source,x_news_post_ids) VALUES($1,'alice',$2,'News','https://x.com/i/news/43','A < B','<p>A &lt; B</p>','feed',ARRAY['1','2'])`,[id(11),id(1)]);
    const network=vi.fn();vi.stubGlobal("fetch",network);
    state.built.mockResolvedValue({html:"<h3>Posts behind this story</h3>Saved",thumb:null});
    expect(await loadXStoryPosts("alice",id(11))).toMatchObject({cached:false,content:"<p>A &lt; B</p><h3>Posts behind this story</h3>Saved"});
    expect(network).not.toHaveBeenCalled();
    expect(state.built).toHaveBeenCalledWith(["1","2"],"test-only",5,expect.objectContaining({userId:"alice",feedId:id(1)}));
    state.built.mockClear();
    expect(await loadXStoryPosts("alice",id(11))).toMatchObject({cached:true});
    expect(state.built).not.toHaveBeenCalled();
  });
  it("cleans counters on source deletion and all private work on account erasure",async()=>{
    await state.pool.query("DELETE FROM feeds WHERE id=$1",[id(1)]);
    expect((await readXUsage("alice")).rows.every((r)=>r.feed_id===null)).toBe(true);
    await state.pool.query("DELETE FROM profiles WHERE user_id='alice'");
    expect((await readXUsage("alice")).rows).toEqual([]);
  });
});
