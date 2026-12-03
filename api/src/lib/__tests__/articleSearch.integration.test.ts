import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
vi.mock('../../adapters/registered.js', () => ({ adapters: [{newsletter:{subtype:'test_hidden'}}] }));
const url=process.env.MCP_TEST_DATABASE_URL;
const state=vi.hoisted(()=>({pool:null as Pool | null}));
vi.mock('../db.js',()=>({getPool:()=>state.pool}));
import { cancellableReadRows } from '../cancellableReadDb.js';
import { chronologicalSearchSql,lightChronologicalSearchSql,searchMatchesSql } from '../articleSearch.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let observer:pg.Pool;
const read=(sql:string,args:unknown[]=[],signal=new AbortController().signal)=>cancellableReadRows(sql,args,signal);
describe.skipIf(!url)('actual search SQL and PostgreSQL cancellation',()=>{
  beforeAll(async()=>{
    const target=new URL(url!);
    if(!['localhost','127.0.0.1'].includes(target.hostname)||target.pathname!='/mcp_test')throw new Error('Disposable CI database required');
    state.pool=new pg.Pool({connectionString:url,max:1,application_name:'progressive-search-test',options:'-c search_path=progressive_search_test,public'});
    observer=new pg.Pool({connectionString:url,max:1});
    await state.pool.query(`CREATE SCHEMA progressive_search_test;
      CREATE FUNCTION progressive_search_test.article_chat_payload(text) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$ SELECT $1::jsonb $$;
      CREATE TABLE feeds(id uuid PRIMARY KEY,user_id text,title text,icon text,feed_type text,feed_subtype text);
      CREATE TABLE articles(id uuid PRIMARY KEY,feed_id uuid,user_id text,title text,excerpt text,content text,ai_summary text,
        url text,image_url text,published_at timestamptz,created_at timestamptz,is_read boolean,is_starred boolean,content_source text,note_folder text,
        search_vec tsvector GENERATED ALWAYS AS (to_tsvector('english',coalesce(title,'')||' '||coalesce(excerpt,'')||' '||coalesce(content,'')||' '||coalesce(ai_summary,''))) STORED);
      CREATE INDEX ON articles USING gin(search_vec);
      CREATE TABLE article_tags(article_id uuid,tag_id uuid);
      CREATE TABLE podcast_transcripts(article_id uuid,user_id text,transcript_text text,search_vec tsvector GENERATED ALWAYS AS (to_tsvector('english',transcript_text)) STORED);
      CREATE TABLE article_comments(id uuid,article_id uuid,user_id text,content text);
      CREATE TABLE article_attachments(id uuid,article_id uuid,user_id text,file_name text,extracted_text text,search_vec tsvector GENERATED ALWAYS AS (to_tsvector('english',file_name||' '||extracted_text)) STORED);
      INSERT INTO feeds VALUES('${id(100)}','alice','Feed',null,'rss',null),('${id(101)}','bob','Foreign',null,'rss',null),('${id(102)}','alice','Hidden',null,'newsletter','test_hidden');`);
    for(let i=1;i<=8;i++) await state.pool.query(`INSERT INTO articles(id,feed_id,user_id,title,excerpt,content,ai_summary,published_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[id(i),id(i===7?101:i===8?102:100),i===7?'bob':'alice',i===1||i>=7?'searchneedle':'Other',i===2?'searchneedle '+ 'x'.repeat(2000):'',i===3?'searchneedle '+ 'body '.repeat(10000):'',i===4?'searchneedle':'',`2020-01-0${i}T00:00:00Z`]);
    await state.pool.query(`INSERT INTO podcast_transcripts VALUES($1,'alice','searchneedle'),($2,'bob','foreignneedle');`,[id(5),id(1)]);
    await state.pool.query(`INSERT INTO article_comments VALUES($1,$2,'alice','{"role":"assistant","text":"searchneedle"}'),($3,$4,'alice','{"role":"user","text":"foreignneedle"}')`,[id(200),id(6),id(201),id(7)]);
    await state.pool.query(`INSERT INTO article_attachments(id,article_id,user_id,file_name,extracted_text) VALUES($1,$2,'alice','Evidence.txt','searchneedle'),($3,$4,'bob','Secret.txt','foreignneedle')`,[id(300),id(5),id(301),id(1)]);
  });
  afterAll(async()=>{if(state.pool){await state.pool.query('DROP SCHEMA progressive_search_test CASCADE');await state.pool.end();}await observer?.end();});
  it('matches rich/light chronological IDs across old articles, transcripts, chat and files before LIMIT',async()=>{
    const rich=await read(chronologicalSearchSql,['alice','searchneedle',50]);
    const light=await read(lightChronologicalSearchSql,['alice','searchneedle',50]);
    expect(light.map(r=>r.id)).toEqual([6,5,4,3,2,1].map(id));expect(rich.map(r=>r.id)).toEqual(light.map(r=>r.id));
    expect((await read(lightChronologicalSearchSql,['alice','searchneedle',1])).map(r=>r.id)).toEqual([id(6)]);
    expect(JSON.stringify(light).length).toBeLessThan(JSON.stringify(rich).length/5);
    for(const row of light){for(const field of ['content','ai_summary','search_vec','user_id'])expect(row).not.toHaveProperty(field);expect(row.excerpt.length).toBeLessThanOrEqual(1000);}
  });
  it('preserves safe snippet evidence and parent/child owner isolation',async()=>{
    const matches=await read(searchMatchesSql,['alice','searchneedle',[1,2,3,4,5,6,7].map(id)]);
    for(const kind of ['title','excerpt','content','summary','transcript','chat','attachment'])expect(matches.some(r=>r.kind===kind&&r.headline.includes('<mark>searchneedle</mark>'))).toBe(true);
    expect(await read(lightChronologicalSearchSql,['alice','foreignneedle',50])).toEqual([]);
    expect(await read(searchMatchesSql,['alice','foreignneedle',[id(1),id(7)]])).toEqual([]);
    expect(await read(searchMatchesSql,['bob','searchneedle',[1,2,3,4,5,6].map(id)])).toEqual([]);
    await state.pool.query('UPDATE articles SET title=$1,ai_summary=$2 WHERE id=$3',['crossalpha','crossbeta',id(1)]);
    expect((await read(searchMatchesSql,['alice','crossalpha crossbeta',[id(1)]])).some(r=>r.kind==='article')).toBe(true);
  });
  it('falls back beyond the chronological probe, including zero recent hits, ties, NULL dates and hidden feeds',async()=>{
    await state.pool.query(`INSERT INTO articles(id,feed_id,user_id,title,published_at)
      SELECT ('00000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,$1,'alice','Filler',now() FROM generate_series(1000,1600) n`,[id(100)]);
    await state.pool.query('UPDATE articles SET title=$1,published_at=NULL WHERE id=$2',['searchneedle',id(1)]);
    expect((await read(lightChronologicalSearchSql,['alice','searchneedle',50])).map(r=>r.id)).toEqual([6,5,4,3,2,1].map(id));
    // The complete broad-term page is proved by the recent probe. A hidden feed
    // must not consume its quota, and UUID ties follow the same native ordering.
    await state.pool.query("UPDATE articles SET title='broadneedle' WHERE id=ANY($1::uuid[])",[Array.from({length:601},(_,i)=>id(1000+i))]);
    await state.pool.query("UPDATE articles SET title='broadneedle',published_at=now()+interval '1 day' WHERE id=$1",[id(8)]);
    const broad=await read(lightChronologicalSearchSql,['alice','broadneedle',50]);
    expect(broad.map(r=>r.id)).toEqual(Array.from({length:50},(_,i)=>id(1600-i)));
  });
  it('cancels actual pg_sleep work, discards its lease, and cannot cancel the next pooled request',async()=>{
    const controller=new AbortController();
    const pending=expect(read('SELECT pg_sleep(10)',[],controller.signal)).rejects.toMatchObject({name:'AbortError'});
    let pid:number|undefined;
    for(let i=0;i<100&&!pid;i++){
      pid=(await observer.query("SELECT pid FROM pg_stat_activity WHERE application_name='progressive-search-test' AND query='SELECT pg_sleep(10)' AND state='active'")).rows[0]?.pid;
      if(!pid)await new Promise(r=>setTimeout(r,10));
    }
    expect(pid).toBeTruthy();controller.abort();await pending;
    const next=await read('SELECT pg_backend_pid() AS pid, 1 AS ok');expect(next[0].ok).toBe(1);expect(next[0].pid).not.toBe(pid);
    let active=true;
    for(let i=0;i<100&&active;i++){
      active=(await observer.query('SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND state=\'active\'',[pid])).rowCount!>0;
      if(active)await new Promise(r=>setTimeout(r,10));
    }
    expect(active).toBe(false);expect((await read('SELECT 2 AS ok'))[0].ok).toBe(2);
  });
  it('reports real pool wait separately from SELECT work and releases its lease',async()=>{
    const lease=await state.pool.connect();const observe=vi.fn();
    const pending=cancellableReadRows('SELECT 1 AS ok',[],new AbortController().signal,observe);
    await new Promise(r=>setTimeout(r,30));lease.release();
    expect(await pending).toEqual([{ok:1}]);
    expect(observe).toHaveBeenCalledOnce();const timing=observe.mock.calls[0][0];
    expect(timing.pool_total_start).toBe(1);expect(timing.pool_idle_start).toBe(0);
    expect(timing.acquire_ms).toBeGreaterThanOrEqual(20);expect(timing.sql_ms).toBeGreaterThanOrEqual(0);
    expect(timing.total_ms).toBeGreaterThanOrEqual(timing.acquire_ms);
    expect(state.pool.idleCount).toBe(1);expect(state.pool.waitingCount).toBe(0);
  });
});
