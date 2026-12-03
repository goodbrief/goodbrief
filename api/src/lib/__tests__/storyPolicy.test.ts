import {describe,it,expect} from 'vitest';
import {storyPolicy,storySchedule,storySlot} from '../storyPolicy.js';
describe('story policy contract',()=>{
  it('defaults to library-only and material publication',()=>{
    expect(storyPolicy({})).toMatchObject({sources:'library',publication:'material',publish_updates:true});
  });
  it('accepts but retires stored legacy output caps without changing other settings',()=>{
    const policy=storyPolicy({sources:'both',max_output_tokens:16000,instructions:'Write the full report'});
    expect(policy).toMatchObject({sources:'both',instructions:'Write the full report'});
    expect(policy).not.toHaveProperty('max_output_tokens');
    expect(storyPolicy({})).not.toHaveProperty('max_output_tokens');
  });
  it('rejects unknown settings, owners, invalid dates and unbounded work',()=>{
    for(const p of [{user_id:'bob'},{sources:'everything'},{max_searches:100},{max_output_tokens:0},{expires_at:'tomorrow'},{feed_ids:['invalid']},{show_in_all:'true'}])expect(()=>storyPolicy(p)).toThrow();
  });
  it('supports multi-day, one-off, timezone and end-of-month schedules',()=>{
    const weekly=storySchedule({frequency:'weekly',days:[1,4],hour:7,timezone:'Europe/Zurich'})!;
    expect(storySlot(weekly,new Date('2026-10-22T10:00:00Z'))).toContain('2026-10-22T7');
    expect(storySlot(weekly,new Date('2026-10-21T10:00:00Z'))).toContain('2026-10-19T7');
    const once=storySchedule({frequency:'once',at:'2027-01-04T07:00:00+01:00'})!;
    expect(storySlot(once,new Date('2027-01-04T05:59:00Z'))).toBeNull();
    expect(storySlot(once,new Date('2027-01-04T06:00:00Z'))).toBe(once.at);
    expect(storySlot(storySchedule({frequency:'monthly',day:31,hour:7})!,new Date('2026-02-28T10:00:00Z'))).toContain('2026-02-28');
  });
  it('preserves quarterly and relative-weekday schedules with a timezone',()=>{
    const quarterly=storySchedule({frequency:'monthly',month_interval:3,day_of_month:5,hour:7,timezone:'Europe/Zurich'})!;
    expect(storySlot(quarterly,new Date('2026-11-05T10:00:00Z'))).toContain('2026-10-05T7');
    expect(storySlot(quarterly,new Date('2027-01-05T10:00:00Z'))).toContain('2027-01-05T7');
    const lastFriday=storySchedule({frequency:'monthly',monthly_type:'relative_weekday',week_ordinal:-1,monthly_day_of_week:5})!;
    expect(storySlot(lastFriday,new Date('2026-10-30T10:00:00Z'))).toContain('2026-10-30');
    expect(storySlot(lastFriday,new Date('2026-10-23T10:00:00Z'))).toContain('2026-09-25');
    for(const bad of [{month_interval:0},{month_interval:13},{week_ordinal:0},{monthly_day_of_week:7},{monthly_type:'invalid'}])expect(()=>storySchedule({frequency:'monthly',...bad})).toThrow();
  });
  it('uses one slot across DST folds and rejects bad schedules',()=>{
    const hourly=storySchedule({frequency:'hourly',timezone:'Europe/Zurich'})!;
    expect(storySlot(hourly,new Date('2026-10-25T00:30:00Z'))).toBe(storySlot(hourly,new Date('2026-10-25T01:30:00Z')));
    for(const s of [{frequency:'seconds'},{frequency:'daily',timezone:'not/a/zone'},{frequency:'once',at:'2027-01-01'},{frequency:'weekly',days:[]}])expect(()=>storySchedule(s)).toThrow();
  });
});
