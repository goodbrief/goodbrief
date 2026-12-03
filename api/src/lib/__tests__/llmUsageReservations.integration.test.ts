import {beforeAll,afterAll,beforeEach,describe,it,expect,vi} from 'vitest';
import {Pool} from 'pg';
const url=process.env.MCP_TEST_DATABASE_URL;
const state=vi.hoisted(()=>({pool:null as Pool | null}));
vi.mock('../db.js',()=>({getPool:()=>state.pool,query:(sql:string,args:unknown[])=>state.pool.query(sql,args),
  queryOne:async(sql:string,args:unknown[])=>(await state.pool.query(sql,args)).rows[0]||null}));
import {reserveLLMBudget,recordLLMUsage} from '../llmUsage.js';
describe.skipIf(!url)('long recap reservation accounting with real PostgreSQL',()=>{
  beforeAll(async()=>{
    const target=new URL(url!);
    if(!['localhost','127.0.0.1'].includes(target.hostname)||target.pathname!=='/mcp_test')throw new Error('Disposable database required');
    state.pool=new Pool({connectionString:url,options:'-c search_path=recap_usage_test,public'});
    await state.pool.query(`CREATE SCHEMA recap_usage_test;
      CREATE TABLE profiles(user_id text PRIMARY KEY,preferences jsonb NOT NULL DEFAULT '{}');
      CREATE TABLE llm_usage(id bigserial PRIMARY KEY,user_id text,feature text,model text,provider text,key_source text,key_id text,
        prompt_tokens bigint DEFAULT 0,completion_tokens bigint DEFAULT 0,total_tokens bigint DEFAULT 0,
        audio_seconds double precision DEFAULT 0,created_at timestamptz NOT NULL DEFAULT now())`);
  });
  afterAll(async()=>{if(state.pool){await state.pool.query('DROP SCHEMA recap_usage_test CASCADE');await state.pool.end();}});
  beforeEach(async()=>{await state.pool.query("TRUNCATE profiles,llm_usage;INSERT INTO profiles VALUES('alice','{}')");});
  it('keeps an in-flight recap beyond35 minutes, settles actual usage, and still expires abandoned work',async()=>{
    const inserted=await state.pool.query(`INSERT INTO llm_usage(user_id,feature,model,provider,key_source,key_id,total_tokens,created_at)
      VALUES('alice','__reservation__:recap','gemini-4-neon','gemini','custom','own-gemini',100,now()-interval '40 minutes'),
        ('alice','__reservation__:recap','gemini-4-neon','gemini','custom','own-gemini',100,now()-interval '90 minutes'),
        ('alice','__reservation__:podcast','whisper','openrouter','custom','own-openrouter',100,now()-interval '40 minutes') RETURNING id`);
    const active=Number(inserted.rows[0].id);
    await reserveLLMBudget({userId:'alice',feature:'other-call',model:'gemini-4-hydrogen',provider:'gemini',keySource:'custom',keyId:'own-gemini',estimatedTokens:10});
    expect((await state.pool.query("SELECT id FROM llm_usage WHERE feature LIKE '__reservation__:%' ORDER BY id")).rows.map((r)=>Number(r.id)))
      .toContain(active);
    expect((await state.pool.query('SELECT id FROM llm_usage WHERE id=ANY($1::bigint[])',[[inserted.rows[1].id,inserted.rows[2].id]])).rows).toHaveLength(0);
    await recordLLMUsage({userId:'alice',feature:'recap',model:'gemini-4-neon',provider:'gemini',keySource:'custom',keyId:'own-gemini',
      reservation:{id:active},usage:{promptTokens:123,completionTokens:45,totalTokens:200}});
    expect((await state.pool.query('SELECT feature,total_tokens FROM llm_usage WHERE id=$1',[active])).rows[0])
      .toEqual({feature:'recap',total_tokens:'200'});
  });
});
