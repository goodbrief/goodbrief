import { planNodes } from "../../test/queryPlan.js";
import { afterAll,beforeAll,describe,expect,it } from "vitest";
import { Pool } from "pg";
import { articleListSql } from "../articleListSql.js";
const databaseUrl=process.env.MCP_TEST_DATABASE_URL;
const types=["agent_news","newsletter","youtube","podcast","publication","x","rss","crawler","story"];
let pool:Pool;
describe.skipIf(!databaseUrl)("UI article pagination on PostgreSQL",()=>{
  beforeAll(async()=>{
    const target=new URL(databaseUrl!);
    if(!["localhost","127.0.0.1"].includes(target.hostname)||target.pathname!=="/mcp_test") throw new Error("Disposable DB required");
    pool=new Pool({connectionString:databaseUrl,options:"-c search_path=article_list_test,public"});
    await pool.query(`CREATE SCHEMA article_list_test;
      CREATE TABLE feeds(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id text,feed_type text,category text,exclude_from_all boolean DEFAULT false);
      CREATE TABLE articles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),feed_id uuid,user_id text,published_at timestamptz,is_read boolean,content text);
      CREATE INDEX list_feed_date ON articles(user_id,feed_id,published_at DESC,id DESC);
      CREATE INDEX list_user_date ON articles(user_id,published_at DESC);
      `);
    await pool.query("INSERT INTO feeds(user_id,feed_type,category) SELECT 'alice',t,'Research' FROM unnest($1::text[]) t CROSS JOIN generate_series(1,2)",[types]);
    await pool.query(`
      INSERT INTO articles(feed_id,user_id,published_at,is_read,content)
        SELECT id,user_id,'2026-10-14'::timestamptz - (n/2)*interval '1 hour',n%2=0,'report'
        FROM feeds CROSS JOIN generate_series(1,8) n;`);
    await pool.query(`INSERT INTO feeds(user_id,feed_type,category) VALUES ('bob','agent_news','Research'),('alice','noise','Noise');
      INSERT INTO articles(feed_id,user_id,published_at,is_read,content)
        SELECT id,user_id,now()-n*interval '1 minute',false,repeat('wide unrelated content ',50)
        FROM feeds CROSS JOIN generate_series(1,10000) n WHERE feed_type='noise';
      INSERT INTO articles(feed_id,user_id,published_at,is_read,content)
        SELECT id,'alice',now(),false,'wrong-owner feed' FROM feeds WHERE user_id='bob';
      ANALYZE articles; ANALYZE feeds;`);
  });
  afterAll(async()=>{if(pool){await pool.query("DROP SCHEMA article_list_test CASCADE");await pool.end();}});
  it.each(types)("returns exact ordered pages for all %s sources",async type=>{
    const params=["alice",type];
    const sql=articleListSql("a.id,a.content",["a.user_id=$1"],["f.feed_type=$2"],3,2);
    const actual=(await pool.query(sql,params)).rows;
    const expected=(await pool.query(`SELECT a.id,a.content FROM articles a JOIN feeds f ON f.id=a.feed_id
      WHERE a.user_id=$1 AND f.user_id=$1 AND f.feed_type=$2 ORDER BY a.published_at DESC,a.id DESC LIMIT 3 OFFSET 2`,params)).rows;
    expect(actual).toEqual(expected);expect(actual).toHaveLength(3);
  });
  it("uses per-feed indexes without scanning unrelated article history",async()=>{
    const sql=articleListSql("a.id",["a.user_id=$1"],["f.feed_type=$2"],3,0);
    const plan=(await pool.query("EXPLAIN (ANALYZE,FORMAT JSON) "+sql,["alice","agent_news"])).rows[0]["QUERY PLAN"][0].Plan;
    const nodes=planNodes(plan);
    expect(nodes.some(n=>n["Index Name"]==="list_feed_date")).toBe(true);
    expect(nodes.some(n=>n["Relation Name"]==="articles"&&n["Node Type"]==="Seq Scan")).toBe(false);
    expect(nodes.filter(n=>n["Index Name"]==="list_feed_date").every(n=>n["Actual Rows"]<100)).toBe(true);
  });
  it("composes category, unread and pagination before enrichment",async()=>{
    const params=["alice","Research"];
    const actual=(await pool.query(articleListSql("a.id",["a.user_id=$1","a.is_read=false"],["f.category=$2"],5,4),params)).rows;
    const expected=(await pool.query(`SELECT a.id FROM articles a JOIN feeds f ON f.id=a.feed_id WHERE a.user_id=$1 AND f.user_id=$1 AND f.category=$2 AND a.is_read=false ORDER BY a.published_at DESC,a.id DESC LIMIT 5 OFFSET 4`,params)).rows;
    expect(actual).toEqual(expected);
  });
  it("keeps the global list owner-bound with deterministic date ties",async()=>{
    const rows=(await pool.query(articleListSql("a.content",["a.user_id=$1"],[],50,0),["alice"])).rows;
    expect(rows).toHaveLength(50);expect(rows.some(r=>r.content==="wrong-owner feed")).toBe(false);
  });
  it("returns an empty page for an unknown type",async()=>{
    expect((await pool.query(articleListSql("a.id",["a.user_id=$1"],["f.feed_type=$2"],50,0),["alice","missing"])).rows).toEqual([]);
  });
});
