import type { Pool } from "pg";
import { afterAll,beforeAll,describe,expect,it,vi } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const databaseUrl=process.env.MCP_TEST_DATABASE_URL;
const state=vi.hoisted(()=>({pool:null as Pool | null,network:vi.fn()}));
vi.mock("../../lib/db.js",()=>({
  query:(sql:string,args:unknown[])=>state.pool.query(sql,args),
  queryOne:async(sql:string,args:unknown[])=>(await state.pool.query(sql,args)).rows[0]||null,
  queryRows:async(sql:string,args:unknown[])=>(await state.pool.query(sql,args)).rows,
}));
vi.mock("../../lib/xCredentials.js",()=>({resolveUserXBearerToken:async()=>"test-only",XKeyRequiredError:class extends Error{}}));
vi.mock("../../lib/errorLogger.js",()=>({logError:vi.fn()}));
import { syncXAccount,syncXNews } from "../adapters/x.js";
import { withXWork,readXUsage } from "../../lib/xUsage.js";
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const news={id:id(1),user_id:"alice",title:"AI",url:"x-news://AI",feed_type:"x",feed_subtype:"news",extraction_config:{news_query:"AI",max_results:50},sync_last_success_at:null};
const data={id:"42",name:"Story",summary:"Initial",updated_at:"2026-11-06T07:00:00Z",cluster_posts_results:[{post_id:"100"}]};
const response=(value:unknown)=>new Response(JSON.stringify(value),{status:200});

describe.skipIf(!databaseUrl)("X adapters with real owner-bound PostgreSQL writes",()=>{
  useBaselineDatabase(databaseUrl, db => { state.pool = db; });
  beforeAll(async()=>{
    await state.pool.query("INSERT INTO profiles(user_id) VALUES ('alice'), ('bob')");
    await state.pool.query("INSERT INTO feeds(id,user_id,title,url,extraction_config) VALUES($1,'alice','AI','x-news://AI',$2)",[id(1),news.extraction_config]);
    vi.stubGlobal("fetch",state.network);
  });
  afterAll(() => vi.unstubAllGlobals());

  it("inserts once, stores reusable post IDs, and counts unchanged returns without article writes",async()=>{
    state.network.mockImplementation(async()=>response({data:[data]}));
    expect(await syncXNews(news,{isCron:false})).toMatchObject({status:"success",inserted:1});
    let row=(await state.pool.query("SELECT * FROM articles WHERE user_id='alice'")).rows[0];
    expect(row.x_news_post_ids).toEqual(["100"]);
    expect(new URL(state.network.mock.calls[0][0]).searchParams.get("max_results")).toBe("50");
    expect(new URL(state.network.mock.calls[0][0]).searchParams.get("max_age_hours")).toBe("168");
    await state.pool.query(`CREATE FUNCTION reject_unchanged_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'unchanged article was rewritten'; END $$;
      CREATE TRIGGER reject_unchanged_write BEFORE UPDATE ON articles FOR EACH ROW EXECUTE FUNCTION reject_unchanged_write();`);
    expect(await syncXNews(news,{isCron:false})).toMatchObject({status:"success",inserted:0,extra:{unchanged:1}});
    await state.pool.query("DROP TRIGGER reject_unchanged_write ON articles");
    const usage=await readXUsage("alice");
    expect(usage.rows).toEqual([expect.objectContaining({requests:2,news:2,new_articles:1,unchanged_articles:1})]);
    row=(await state.pool.query("SELECT extraction_config FROM feeds WHERE id=$1",[id(1)])).rows[0];
    expect(row.extraction_config.max_results).toBe(50);
    expect(row.extraction_config.x_news_state.query_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(row.extraction_config.x_last_success_at).toBeTruthy();
  });
  it("updates an evolving summary using both write fences, preserving cards/read/star state",async()=>{
    await state.pool.query("UPDATE articles SET is_read=true,is_starred=true,content_source='web',content='<p>Initial</p><h3>Posts behind this story</h3>Paid snapshot'");
    state.network.mockImplementation(async()=>response({data:[{...data,summary:"Updated",updated_at:"2026-11-06T08:00:00Z"}]}));
    expect(await syncXNews(news,{isCron:false})).toMatchObject({status:"success",inserted:0,extra:{updated:1}});
    const rows=(await state.pool.query("SELECT * FROM articles")).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({excerpt:"Updated",content:"<p>Updated</p><h3>Posts behind this story</h3>Paid snapshot",is_read:true,is_starred:true});
    expect((await state.pool.query("SELECT * FROM x_api_work")).rows).toEqual([]);
  });
  it("coalesces concurrent feed checks and respects completed hourly slots",async()=>{
    state.network.mockClear();
    await withXWork("alice",`feed:${news.id}`,async()=>{
      expect(await syncXNews(news,{isCron:false})).toMatchObject({status:"skipped"});
    });
    expect(state.network).not.toHaveBeenCalled();
    expect(await syncXNews(news,{isCron:true})).toMatchObject({status:"skipped"});
    expect(state.network).not.toHaveBeenCalled();
  });
  it("preserves original/quoted attribution through real timeline inserts without fetching the known author",async()=>{
    const config={};
    await state.pool.query("INSERT INTO feeds(id,user_id,title,url,extraction_config) VALUES($1,'alice','@owner','x://@owner',$2)",[id(2),config]);
    state.network.mockImplementation(async(url:string)=>url.includes("/users/by/username/") ? response({data:{id:"123",name:"Owner name",username:"owner"}}) : response({data:[{id:"200",author_id:"123",text:"Own comment",created_at:"2026-11-06T08:00:00Z",referenced_tweets:[{type:"quoted",id:"201"}]}],
      includes:{tweets:[{id:"201",author_id:"999",text:"Original"}],users:[{id:"999",username:"original"}]}}));
    const feed={...news,id:id(2),title:"@owner",url:"x://@owner",feed_subtype:null,extraction_config:config};
    expect(await syncXAccount(feed,{isCron:false})).toMatchObject({status:"success",inserted:1});
    const article=(await state.pool.query("SELECT content FROM articles WHERE feed_id=$1",[id(2)])).rows[0];
    expect(article.content).toContain("https://x.com/owner");
    expect(article.content).toContain("https://x.com/original");
    expect(article.content).toContain("Original");
    expect(new URL(state.network.mock.calls.at(-1)[0]).searchParams.get("expansions")?.split(",")).not.toContain("author_id");
    expect((await state.pool.query("SELECT extraction_config,title FROM feeds WHERE id=$1",[id(2)])).rows[0]).toMatchObject({title:"Owner name",extraction_config:{x_user_id:"123"}});
    state.network.mockClear();
    expect(await syncXAccount(feed,{isCron:false})).toMatchObject({status:"success",inserted:0});
    expect(state.network).toHaveBeenCalledOnce();
    expect(state.network.mock.calls[0][0]).toContain("/users/123/tweets?");
    expect((await readXUsage("bob")).rows).toEqual([]);
  });
  it("does not stamp the replacement query as checked when settings change in flight",async()=>{
    const before=(await state.pool.query("SELECT extraction_config FROM feeds WHERE id=$1",[id(1)])).rows[0].extraction_config;
    state.network.mockImplementation(async()=>{
      await state.pool.query("UPDATE feeds SET extraction_config=extraction_config||'{\"news_query\":\"New query\"}'::jsonb WHERE id=$1",[id(1)]);
      return response({data:[{...data,summary:"Final update"}]});
    });
    expect(await syncXNews(news,{isCron:false})).toMatchObject({status:"skipped",reason:expect.stringContaining("Source changed")});
    const after=(await state.pool.query("SELECT extraction_config FROM feeds WHERE id=$1",[id(1)])).rows[0].extraction_config;
    expect(after.news_query).toBe("New query");
    expect(after.x_last_success_at).toBe(before.x_last_success_at);
    expect(after.x_news_state).toEqual(before.x_news_state);
  });
});
