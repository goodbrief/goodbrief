import { describe,it,expect } from 'vitest';
import { adminSignal,adminActionable,adminAlertExecution } from '../adminAlertPolicy.js';
import { adminIncidentEmail } from '../adminAlerts.js';

describe('action-based admin policy',()=>{
  it('ignores user sources, private media, BYOK, browser reports and notification rows',()=>{
    for(const fn of ['fetch-feed','sync-all-feeds','process-podcast-episode','newsletter-retry']) {
      expect(adminSignal({functionName:fn,message:'HTTP 503 unavailable'})).toBeNull();
    }
    expect(adminSignal({functionName:'article-chat',message:'quota exceeded',details:{key_source:'custom'}})).toBeNull();
    expect(adminSignal({functionName:'csp-report',message:'TypeError'})).toBeNull();
    expect(adminSignal({functionName:'x',message:'syntax error',source:'client'})).toBeNull();
    expect(adminSignal({functionName:'processing-failure-notification',message:'Error'})).toBeNull();
  });
  it('does not hide our own SQL/code/provider-contract bugs inside source routines',()=>{
    expect(adminSignal({functionName:'fetch-feed',message:'column new_field does not exist',details:{managed_source:true}})).toMatchObject({category:'database_contract',urgent:true});
    expect(adminSignal({functionName:'process-podcast-episode',message:'TypeError: cannot read properties'})).toMatchObject({category:'application',urgent:false});
    expect(adminSignal({functionName:'process-podcast-episode',message:'cannot read properties',error:new TypeError('cannot read properties')})).toMatchObject({category:'application',urgent:true});
    expect(adminSignal({functionName:'story-research',message:'Story failed',error:new Error('unsupported model')})).toMatchObject({category:'provider_contract',urgent:true});
    expect(adminSignal({functionName:'llm',message:'OwnerKeyLeak'})).toMatchObject({category:'credential_isolation',urgent:true});
  });
  it('requires sustained independent evidence, not three log lines from one run',()=>{
    const row={first_seen:'2026-10-23T05:00Z',last_seen:'2026-10-23T06:01Z',attempts:3,windows:3,urgent:false};
    expect(adminActionable(row)).toBe(true);
    expect(adminActionable({...row,attempts:1})).toBe(false);
    expect(adminActionable({...row,windows:1})).toBe(false);
    expect(adminActionable({...row,last_seen:'2026-10-23T05:59Z'})).toBe(false);
    expect(adminActionable({...row,attempts:1,windows:1,urgent:true})).toBe(true);
  });
  it('groups by safe operation/model/category without including remote content or user data',()=>{
    const a=adminSignal({functionName:'article-chat',message:'503 PRIVATE-ONE',details:{model:'gemini-3.8-flash'}});
    const b=adminSignal({functionName:'article-chat',message:'503 PRIVATE-TWO',details:{model:'gemini-3.8-flash'}});
    expect(a?.fingerprint).toBe(b?.fingerprint);
    expect(JSON.stringify(a)).not.toContain('PRIVATE');
    expect(adminSignal({functionName:'article-chat',message:'503',details:{model:'Bearer secret'}})?.model).toBe('not recorded');
  });
  it('isolates concurrent execution correlation',async()=>{
    const values=await Promise.all(['a','b'].map(id=>adminAlertExecution.run(id,async()=>{await Promise.resolve();return adminAlertExecution.getStore();})));
    expect(values).toEqual(['a','b']);expect(adminAlertExecution.getStore()).toBeUndefined();
  });
  it('provides an escaped, copyable action without raw errors',()=>{
    const email=adminIncidentEmail({category:'database_contract',operation:'<script>',model:'not recorded',attempts:3,windows:3,first_seen:'a',last_seen:'b',latest_log_id:'123'});
    expect(email.html).not.toContain('<script>');expect(email.text).toContain('database schema');
    expect(email.text).toContain('Latest log ID: 123');expect(email.text).toContain('not proof');
  });
});
