import { describe,it,expect,vi } from 'vitest';
vi.mock('../db.js',()=>({query:vi.fn(),queryOne:vi.fn(),queryRows:vi.fn(),getPool:vi.fn()}));
vi.mock('../firebase.js',()=>({getAuth:vi.fn()}));
vi.mock('../secrets.js',()=>({getSecret:vi.fn()}));
vi.mock('../errorLogger.js',()=>({logError:vi.fn()}));
import { reviewEmail } from '../sourceHealthMaintenance.js';
describe('Housekeeping email',()=>{
 it('includes all silent and stopped sources, processing failures, lifecycle changes and non-mutating review link',()=>{
  const snapshot={days:90,settings:{auto_apply:true},stats:{articles:20,marked_read:5,recaps:2},usage:[{tokens:1000,audio_seconds:120}],
   feeds:[{title:'Quiet <newsletter>',quiet:true,expected_days:45,state:'healthy'},{title:'Stopped feed',paused:true}],
   work:[{title:'Failed transcript',kind:'podcast',state:'suspended',reason:'credentials'}],events:[{title:'Recovered feed',event:'recovered',actor:'system',created_at:'2026-10-22'}]};
  const mail=reviewEmail(snapshot);
  for(const label of ['Stopped feed','Failed transcript','Recovered feed','14 days','https://app.goodbrief.co/?panel=source-health']) {
   expect(mail.html).toContain(label);expect(mail.text).toContain(label);
  }
  expect(mail.html).toContain('Quiet &lt;newsletter&gt;');expect(mail.html).not.toContain('Quiet <newsletter>');
  expect(mail.text).toContain('not proof');expect(mail.text).toContain('1000 recorded tokens');expect(mail.text).toContain('2 audio minutes');
  expect(mail.html).not.toContain('?action=');
 });
});
