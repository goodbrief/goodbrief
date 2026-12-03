import { afterAll,beforeAll,beforeEach,describe,it,expect,vi } from 'vitest';
import { Pool } from 'pg';
const state=vi.hoisted(()=>({pool:null as Pool | null}));
vi.mock('../db.js',()=>({getPool:()=>state.pool}));
vi.mock('../secrets.js',()=>({getSecret:async()=> 'test-mail-key'}));
import { evaluateAdminAlerts } from '../adminAlerts.js';
import { adminSignal,ADMIN_ALERT_FUNCTION } from '../adminAlertPolicy.js';
import { ADMIN_EVIDENCE_SQL } from '../adminIncidentState.js';
const url=process.env.MCP_TEST_DATABASE_URL;
describe.skipIf(!url)('admin incidents (disposable PostgreSQL)',()=>{
  beforeAll(async()=>{
    const parsed=new URL(url!);
    if(!['localhost','127.0.0.1'].includes(parsed.hostname)||parsed.pathname!=='/mcp_test')throw new Error('Disposable DB required');
    state.pool=new Pool({connectionString:url,options:'-c search_path=admin_alert_test,public'});
    await state.pool.query(`CREATE SCHEMA admin_alert_test;
      CREATE TABLE error_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),source text,function_name text,user_id text,level text,message text,details jsonb,is_critical boolean,alert_sent_at timestamptz,created_at timestamptz DEFAULT now());
      CREATE TABLE source_health_work(user_id text,work_key text,last_success_at timestamptz);`);
  });
  beforeEach(async()=>{
    await state.pool.query('TRUNCATE error_logs,source_health_work');
    vi.stubGlobal('fetch',vi.fn().mockImplementation(async()=>new Response('{"id":"mail-1"}',{status:200})));
  });
  afterAll(async()=>{vi.unstubAllGlobals();if(state.pool){await state.pool.query('DROP SCHEMA admin_alert_test CASCADE');await state.pool.end();}});
  async function failure(minutes:number,execution:string,extra: Record<string, unknown>={}) {
    const signal=adminSignal({functionName:'story-research',message:'503 unavailable',details:extra});
    await state.pool.query(`INSERT INTO error_logs(user_id,function_name,level,message,details,created_at)
      VALUES('alice','story-research','error','PRIVATE RAW ERROR',$1,now()-$2::int*interval '1 minute')`,[JSON.stringify({admin_signal:signal,admin_execution:execution,run_id:extra.run_id}),minutes]);
  }
  const outbox=async()=> (await state.pool.query('SELECT * FROM error_logs WHERE function_name=$1',[ADMIN_ALERT_FUNCTION])).rows;
  it('does not alert for a burst or repeated logging of one execution',async()=>{
    await failure(61,'same');await failure(30,'same');await failure(0,'same');
    await evaluateAdminAlerts();expect(fetch).not.toHaveBeenCalled();expect(await outbox()).toHaveLength(0);
  });
  it('counts retries of the same story run once across worker executions and windows',async()=>{
    const run_id='00000000-0000-4000-8000-000000000010';
    await failure(125,'attempt-1',{run_id});await failure(64,'attempt-2',{run_id});await failure(0,'attempt-3',{run_id});
    const [incident]=(await state.pool.query(ADMIN_EVIDENCE_SQL)).rows;
    expect(incident).toMatchObject({attempts:1,windows:1});
    expect(incident.latest_log_id).toBeTruthy();
    await evaluateAdminAlerts();expect(fetch).not.toHaveBeenCalled();expect(await outbox()).toHaveLength(0);
    await failure(63,'other-run-1',{run_id:'00000000-0000-4000-8000-000000000011'});
    await failure(0,'other-run-2',{run_id:'00000000-0000-4000-8000-000000000012'});
    await evaluateAdminAlerts();expect(fetch).toHaveBeenCalledTimes(1);
    expect((await outbox())[0].details.incident).toMatchObject({attempts:3,windows:3});
  });
  it('sends one persistent incident despite concurrent evaluators and new errors',async()=>{
    await failure(65,'one');await failure(32,'two');await failure(0,'three');
    await Promise.all([evaluateAdminAlerts(),evaluateAdminAlerts()]);
    await failure(0,'four');await evaluateAdminAlerts();
    expect(fetch).toHaveBeenCalledTimes(1);expect(await outbox()).toHaveLength(1);
    const body=JSON.parse(vi.mocked(fetch).mock.calls[0][1].body as string);
    expect(body.to).toEqual(['alerts@example.com']);expect(JSON.stringify(body)).not.toContain('PRIVATE RAW ERROR');
    expect((await outbox())[0].details.delivery).toBe('sent');
  });
  it('ignores historical/unclassified logs and confirmed recovered work',async()=>{
    await state.pool.query("INSERT INTO error_logs(level,function_name,message) VALUES('error','fetch-feed','column x does not exist')");
    const story='00000000-0000-4000-8000-000000000001';
    await failure(65,'one',{story_id:story});await failure(32,'two',{story_id:story});await failure(0,'three',{story_id:story});
    await state.pool.query("INSERT INTO source_health_work VALUES('alice',$1,now())",[`story:${story}`]);
    await evaluateAdminAlerts();expect(fetch).not.toHaveBeenCalled();
  });
  it('recovery in another tenant cannot suppress an incident',async()=>{
    const story='00000000-0000-4000-8000-000000000002';
    await failure(65,'one',{story_id:story});await failure(32,'two',{story_id:story});await failure(0,'three',{story_id:story});
    await state.pool.query("INSERT INTO source_health_work VALUES('bob',$1,now())",[`story:${story}`]);
    await evaluateAdminAlerts();expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('retries with identical bytes/key, but never outside the idempotency window',async()=>{
    await failure(65,'one');await failure(32,'two');await failure(0,'three');
    vi.mocked(fetch).mockImplementationOnce(async()=>new Response('temporary',{status:503}));
    await evaluateAdminAlerts();const first=vi.mocked(fetch).mock.calls[0][1];
    await state.pool.query(`UPDATE error_logs SET details=details||jsonb_build_object('last_send_at',(now()-interval '2 hours')::text) WHERE function_name=$1`,[ADMIN_ALERT_FUNCTION]);
    await failure(0,'four');await evaluateAdminAlerts();const second=vi.mocked(fetch).mock.calls[1][1];
    expect(second.body).toBe(first.body);expect(second.headers['Idempotency-Key']).toBe(first.headers['Idempotency-Key']);
    await state.pool.query(`UPDATE error_logs SET details=details||jsonb_build_object('delivery','pending','first_send_at',(now()-interval '24 hours')::text) WHERE function_name=$1`,[ADMIN_ALERT_FUNCTION]);
    await evaluateAdminAlerts();expect(fetch).toHaveBeenCalledTimes(2);expect((await outbox())[0].details.delivery).toBe('uncertain');
  });
  it('cancels queued mail if source work recovered before the retry',async()=>{
    const story='00000000-0000-4000-8000-000000000003';
    await failure(65,'one',{story_id:story});await failure(32,'two',{story_id:story});await failure(0,'three',{story_id:story});
    vi.mocked(fetch).mockImplementationOnce(async()=>new Response('temporary',{status:503}));await evaluateAdminAlerts();
    await state.pool.query("INSERT INTO source_health_work VALUES('alice',$1,now())",[`story:${story}`]);
    await state.pool.query(`UPDATE error_logs SET details=details||jsonb_build_object('last_send_at',(now()-interval '2 hours')::text) WHERE function_name=$1`,[ADMIN_ALERT_FUNCTION]);
    await evaluateAdminAlerts();expect(fetch).toHaveBeenCalledTimes(1);expect((await outbox())[0].details.delivery).toBe('superseded');
  });
  it('sends a concrete database contract failure without waiting for recurrence',async()=>{
    const signal=adminSignal({functionName:'fetch-feed',message:'column x does not exist'});
    await state.pool.query(`INSERT INTO error_logs(function_name,level,details) VALUES('fetch-feed','error',$1)`,[JSON.stringify({admin_signal:signal})]);
    await evaluateAdminAlerts();expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('emits independent health telemetry for a genuinely stuck notification, not a fresh retry',async()=>{
    const log=vi.spyOn(console,'log').mockImplementation(()=>{});
    try {
      await state.pool.query(`INSERT INTO error_logs(function_name,details,created_at)
        VALUES('processing-failure-notification','{"delivery":"pending"}',now()-interval '4 hours')`);
      await evaluateAdminAlerts();
      expect(log).toHaveBeenLastCalledWith(JSON.stringify({goodbrief_notification_pipeline:'evaluated',delivery_blocked:true}));
      await state.pool.query(`UPDATE error_logs SET details='{"delivery":"resolved"}' WHERE function_name='processing-failure-notification'`);
      await evaluateAdminAlerts();
      expect(log).toHaveBeenLastCalledWith(JSON.stringify({goodbrief_notification_pipeline:'evaluated',delivery_blocked:false}));
    } finally {log.mockRestore();}
  });
});
