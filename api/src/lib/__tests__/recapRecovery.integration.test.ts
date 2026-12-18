import {beforeAll,afterAll,beforeEach,describe,it,expect,vi} from 'vitest';
import {Pool} from 'pg';
const url=process.env.MCP_TEST_DATABASE_URL;
const state=vi.hoisted(()=>({pool:null as Pool | null}));
vi.mock('../db.js',()=>({queryOne:async(sql:string,args:unknown[])=>(await state.pool.query(sql,args)).rows[0]||null}));
import {claimRecapRecovery,recapStep,failRecapRecovery,releaseRecapRecovery,queueRecapLease,attachRecapLease,RecapUncertainStepError,recapRetryAllowed,recapRetryEligibility,pruneRecapRecovery} from '../recapRecovery.js';
import type {RecapLease} from '../recapGeneration.js';
const slot='2026-11-27T13:00:00Z',config='stable-fixture';
const claim=async(user='alice',type='sample_weekly',override=false)=>(await claimRecapRecovery(user,type,slot,config,override,true)).lease;
const reject429=()=>Object.assign(new Error('fixture quota'),{provider:'gemini',status:429});
const transportDrop=(code:string)=>Object.assign(new TypeError('terminated',{cause:Object.assign(new Error(`socket ${code}`),{code})}),{provider:'gemini'});
describe('recap retry clock',()=>{
  it('makes the December evening retry eligible before the normally jittered :05 check',()=>{
    const retry=recapRetryEligibility(Date.parse('2026-12-03T16:05:14.983Z'),1);
    expect(retry).toBe('2026-12-03T17:05:00.000Z');
    expect(Date.parse(retry)).toBeLessThan(Date.parse('2026-12-03T17:05:04.395Z'));
  });
  it.each([
    ['2026-12-03T18:09:59.999Z',2,'2026-12-03T22:05:00.000Z',4],
    ['2026-12-03T18:27:04.152Z',1,'2026-12-03T19:25:00.000Z',1],
    ['2026-12-03T23:05:15.000Z',1,'2026-12-04T00:05:00.000Z',1],
  ] as const)('retains essentially the full backoff after %s (attempt %i)',(failed,attempt,expected,hours)=>{
    const retry=recapRetryEligibility(Date.parse(failed),attempt);
    expect(retry).toBe(expected);
    const elapsed=Date.parse(retry)-Date.parse(failed);
    expect(elapsed).toBeGreaterThan(hours*3_600_000-5*60_000);
    expect(elapsed).toBeLessThanOrEqual(hours*3_600_000);
  });
});
describe.skipIf(!url)('durable recap progress and bounded per-slot admission with real PostgreSQL',()=>{
  beforeAll(async()=>{
    const target=new URL(url!);
    if(!['localhost','127.0.0.1'].includes(target.hostname)||target.pathname!=='/mcp_test')throw new Error('Disposable database required');
    state.pool=new Pool({connectionString:url,options:'-c search_path=recap_recovery_test,public'});
    await state.pool.query(`CREATE SCHEMA recap_recovery_test;CREATE TABLE profiles(user_id text PRIMARY KEY,recap_generation_state jsonb NOT NULL DEFAULT '{}')`);
  });
  afterAll(async()=>{if(state.pool){await state.pool.query('DROP SCHEMA recap_recovery_test CASCADE');await state.pool.end();}});
  beforeEach(async()=>{await state.pool.query("TRUNCATE profiles;INSERT INTO profiles VALUES('alice','{}'),('bob','{}')");});
  it('admits one weekly worker, independently per owner/type, without daily-only gaps',async()=>{
    const leases=await Promise.all([claim(),claim()]);expect(leases.filter(Boolean)).toHaveLength(1);
    expect(await claim('bob')).not.toBeNull();expect(await claim('alice','morning')).not.toBeNull();
  });
  it('persists the aligned eligibility on a definite 503 without changing slot or attempt',async()=>{
    const lease=(await claim())!;
    const clock=vi.spyOn(Date,'now').mockReturnValue(Date.parse('2026-12-03T16:05:14.983Z'));
    try {await failRecapRecovery(lease,Object.assign(new Error('unavailable'),{status:503}));}
    finally {clock.mockRestore();}
    await releaseRecapRecovery(lease);
    const saved=(await state.pool.query("SELECT recap_generation_state->'sample_weekly' AS state FROM profiles WHERE user_id='alice'")).rows[0].state;
    expect(saved).toMatchObject({slot,attempt:1,status:'retrying',nextRetryAt:'2026-12-03T17:05:00.000Z'});
    expect(saved).not.toHaveProperty('token');
  });
  it('resumes completed paid preprocessing after a definite provider rejection, but obeys backoff',async()=>{
    const work=vi.fn(async()=>({text:'[1,2]'}));const first=(await claim())!;
    expect(await recapStep(first,'filter',{model:'neon',source:'snapshot'},work)).toEqual({text:'[1,2]'});
    await expect(recapStep(first,'final','same-input',async()=>{throw reject429();})).rejects.toMatchObject({status:429});
    await failRecapRecovery(first,reject429());await releaseRecapRecovery(first);
    expect(await claim()).toBeNull();
    await state.pool.query(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{sample_weekly,nextRetryAt}',to_jsonb((now()-interval '1 second')::text)) WHERE user_id='alice'`);
    const second=(await claim())!;expect(second.recovery?.attempt).toBe(2);
    await recapStep(second,'filter',{model:'neon',source:'snapshot'},work);expect(work).toHaveBeenCalledTimes(1);
    expect(await recapStep(second,'final','same-input',async()=>({text:'Complete'}))).toEqual({text:'Complete'});
  });
  it('stops uncertain timeouts instead of paying again; explicit owner recovery retains completed steps',async()=>{
    const first=(await claim())!,work=vi.fn(async()=>({text:'selected'}));
    await recapStep(first,'filter','snapshot',work);
    const timeout=Object.assign(new Error('deadline'),{name:'RecapGenerationDeadlineError'});
    await expect(recapStep(first,'final','snapshot',async()=>{throw timeout;})).rejects.toThrow('deadline');
    await failRecapRecovery(first,timeout);await releaseRecapRecovery(first);
    for(let i=0;i<5;i++)expect(await claim()).toBeNull();
    const manual=(await claim('alice','sample_weekly',true))!;
    await recapStep(manual,'filter','snapshot',work);expect(work).toHaveBeenCalledTimes(1);
    expect(await recapStep(manual,'final','snapshot',async()=>({text:'Recovered'}))).toEqual({text:'Recovered'});
  });
  it('bounds even definite quota retries to three attempts for the same slot/configuration',async()=>{
    for(let attempt=1;attempt<=3;attempt++){
      const lease=(await claim())!;expect(lease.recovery?.attempt).toBe(attempt);
      await failRecapRecovery(lease,reject429());await releaseRecapRecovery(lease);
      await state.pool.query(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{sample_weekly,nextRetryAt}',to_jsonb((now()-interval '1 second')::text)) WHERE user_id='alice'`);
    }
    expect(await claim()).toBeNull();
    expect((await claimRecapRecovery('alice','sample_weekly','2026-12-04T13:00:00Z',config)).lease).not.toBeNull();
  });
  it('allows only one background execution to attach, including uncertain duplicate submissions',async()=>{
    const lease=(await claim())!;await queueRecapLease(lease,{automatic:true,generationAt:new Date().toISOString()});
    const attached=await Promise.all([attachRecapLease('alice','sample_weekly',lease.token,slot,config),attachRecapLease('alice','sample_weekly',lease.token,slot,config)]);
    expect(attached.filter(Boolean)).toHaveLength(1);
    expect(await attachRecapLease('bob','sample_weekly',lease.token,slot,config)).toBeNull();
    expect(await attachRecapLease('alice','sample_weekly',lease.token,slot,'changed')).toBeNull();
  });
  it('never lets a stale worker persist paid progress or clear a replacement',async()=>{
    const first=(await claim())!;
    await state.pool.query(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{sample_weekly,until}',to_jsonb((now()-interval '1 second')::text)) WHERE user_id='alice'`);
    const current=(await claim())!;
    await expect(recapStep(first,'filter','snapshot',async()=>({text:'Old'}))).rejects.toThrow('safely saved');
    await releaseRecapRecovery(first);expect(await claim()).toBeNull();
    expect(current.token).not.toBe(first.token);
  });
  it('a manual test cannot clear the scheduled circuit breaker or spend its attempt budget',async()=>{
    const first=(await claim())!;await failRecapRecovery(first,new Error('permanent'));await releaseRecapRecovery(first);
    const test=(await claimRecapRecovery('alice','sample_weekly',null,'test')).lease!;
    expect(test.recovery?.slot).toBeNull();await releaseRecapRecovery(test);
    expect(await claim()).toBeNull();
  });
  it('removes a slotless background lease entry cleanly on release after queue and attach',async()=>{
    const audioKey='_audio_00000000-0000-4000-8000-000000000010_discussion';
    const claimed=(await claimRecapRecovery('alice',audioKey,null,'cfg',false,true)).lease!;
    await queueRecapLease(claimed,{jobKind:'audio',digestId:'00000000-0000-4000-8000-000000000010',kind:'discussion',audioLease:'2026-12-04T00:00:00Z'});
    const attached=(await attachRecapLease('alice',audioKey,claimed.token,null,''))!;
    expect(attached).not.toBeNull();
    await releaseRecapRecovery(attached);
    expect((await state.pool.query("SELECT recap_generation_state FROM profiles WHERE user_id='alice'")).rows[0].recap_generation_state).toEqual({});
  });
  it('records pending intent before paid work and refuses an uncertain crashed step',async()=>{
    const lease=(await claim())!;
    await expect(recapStep(lease,'final','snapshot',async()=>{throw new Error('lost response');})).rejects.toThrow('lost response');
    const work=vi.fn();await expect(recapStep(lease,'final','snapshot',work)).rejects.toBeInstanceOf(RecapUncertainStepError);
    expect(work).not.toHaveBeenCalled();
  });
  it('does not treat provider gateway timeouts as definite non-billed rejections',()=>{
    expect(recapRetryAllowed(Object.assign(new Error('quota'),{status:429}))).toBe(true);
    expect(recapRetryAllowed(Object.assign(new Error('gateway'),{status:504}))).toBe(false);
  });
  it('clears pending checkpoint and retries on transient ECONNRESET/EPIPE drops while reusing earlier steps, bounded at 3 attempts',async()=>{
    const filterWork=vi.fn(async()=>({text:'[1,2]'}));
    const first=(await claim())!;
    expect(await recapStep(first,'filter',{model:'neon',source:'snapshot'},filterWork)).toEqual({text:'[1,2]'});
    const reset=transportDrop('ECONNRESET');
    await expect(recapStep(first,'final','same-input',async()=>{throw reset;})).rejects.toBe(reset);
    await failRecapRecovery(first,reset);await releaseRecapRecovery(first);
    expect(first.recovery?.stopped).toBe(false);
    expect(first.recovery?.nextRetryAt).toBeTruthy();

    await state.pool.query(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{sample_weekly,nextRetryAt}',to_jsonb((now()-interval '1 second')::text)) WHERE user_id='alice'`);
    const second=(await claim())!;expect(second.recovery?.attempt).toBe(2);
    await recapStep(second,'filter',{model:'neon',source:'snapshot'},filterWork);expect(filterWork).toHaveBeenCalledTimes(1);
    const epipe=transportDrop('EPIPE');
    await expect(recapStep(second,'final','same-input',async()=>{throw epipe;})).rejects.toBe(epipe);
    await failRecapRecovery(second,epipe);await releaseRecapRecovery(second);
    expect(second.recovery?.stopped).toBe(false);
    expect(second.recovery?.nextRetryAt).toBeTruthy();

    await state.pool.query(`UPDATE profiles SET recap_generation_state=jsonb_set(recap_generation_state,'{sample_weekly,nextRetryAt}',to_jsonb((now()-interval '1 second')::text)) WHERE user_id='alice'`);
    const third=(await claim())!;expect(third.recovery?.attempt).toBe(3);
    await expect(recapStep(third,'final','same-input',async()=>{throw reset;})).rejects.toBe(reset);
    await failRecapRecovery(third,reset);await releaseRecapRecovery(third);
    expect(third.recovery?.stopped).toBe(true);
    expect(third.recovery?.nextRetryAt).toBeUndefined();
    const saved=(await state.pool.query("SELECT recap_generation_state->'sample_weekly' AS state FROM profiles WHERE user_id='alice'")).rows[0].state;
    expect(saved).toMatchObject({slot,attempt:3,status:'stopped',nextRetryAt:null});
    expect(await claim()).toBeNull();
  });
  it('keeps ABORT_ERR pending and non-retryable instead of clearing checkpoint',async()=>{
    const first=(await claim())!;
    const aborted=transportDrop('ABORT_ERR');
    await expect(recapStep(first,'final','snapshot',async()=>{throw aborted;})).rejects.toBe(aborted);
    await failRecapRecovery(first,aborted);await releaseRecapRecovery(first);
    expect(first.recovery?.stopped).toBe(true);
    expect(await claim()).toBeNull();
    const saved=(await state.pool.query("SELECT recap_generation_state->'sample_weekly' AS state FROM profiles WHERE user_id='alice'")).rows[0].state;
    expect(Object.values(saved.checkpoint as Record<string,{state:string}>)).toEqual([{state:'pending'}]);
  });
  it('prunes removed definitions and expires evidence without reopening an uncertain running attempt',async()=>{
    const lease=(await claim())!;await queueRecapLease(lease,{automatic:true,generationAt:new Date().toISOString()});
    await attachRecapLease('alice','sample_weekly',lease.token,slot,config);
    await state.pool.query(`UPDATE profiles SET recap_generation_state=jsonb_set(jsonb_set(recap_generation_state,'{sample_weekly,until}',to_jsonb((now()-interval '1 second')::text)),'{sample_weekly,checkpointUntil}',to_jsonb((now()-interval '1 second')::text)) WHERE user_id='alice'`);
    await pruneRecapRecovery('alice',['sample_weekly']);expect(await claim()).toBeNull();
    await pruneRecapRecovery('alice',[]);
    expect((await state.pool.query("SELECT recap_generation_state FROM profiles WHERE user_id='alice'")).rows[0].recap_generation_state).toEqual({});
  });
});
