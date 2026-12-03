import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {allocateStorySchedule} from '../storyAutoSchedule.js';
import {storySchedule,storySlot} from '../storyPolicy.js';
const auto=(frequency='weekly',extra={})=>storySchedule({frequency,mode:'auto',...extra})!;
describe('stable automatic story spreading',()=>{
  it('indexes schedule lookups by owner and story ID',()=>{
    const schema=readFileSync(new URL('../../../../tools/dev/schema.sql',import.meta.url),'utf8');
    expect(schema).toContain('CREATE INDEX idx_stories_owner_id ON public.stories (user_id, id)');
  });
  it('balances recurring checks while preserving all existing assignments',()=>{
    const peers:ReturnType<typeof allocateStorySchedule>[]=[];
    for(let i=0;i<21;i++)peers.push(allocateStorySchedule(auto(),peers,`owner:${i}`));
    expect(Array.from({length:7},(_,day)=>peers.filter(s=>s.days[0]===day).length)).toEqual(Array(7).fill(3));
    for(const s of peers)expect(allocateStorySchedule(auto(),[], 'new-seed',s)).toMatchObject({days:s.days});
  });
  it('uses existing fixed schedules, spreads monthly dates, and never chooses days29–31',()=>{
    const fixed=storySchedule({frequency:'monthly',day:5})!;
    const peers:ReturnType<typeof allocateStorySchedule>[]=[fixed];
    for(let i=0;i<7;i++)peers.push(allocateStorySchedule(auto('monthly'),peers,`owner:${i}`));
    expect(new Set(peers.map(s=>s.day)).size).toBe(peers.length);
    expect(peers.every(s=>s.day>=1&&s.day<=28)).toBe(true);
    for(const a of peers)for(const b of peers)if(a!==b)expect(Math.min(Math.abs(a.day-b.day),28-Math.abs(a.day-b.day))).toBeGreaterThan(1);
  });
  it('keeps fixed/disabled schedules and legacy day choices unchanged',()=>{
    const fixed=storySchedule({frequency:'weekly',days:[2,4],timezone:'Europe/Istanbul',hour:9})!;
    expect(allocateStorySchedule(fixed,[],'owner')).toBe(fixed);
    expect(allocateStorySchedule(null,[],'owner')).toBeNull();
    expect(()=>storySchedule({frequency:'weekly',mode:'surprise'})).toThrow();
    expect(()=>storySchedule({frequency:'daily',mode:'auto'})).toThrow();
  });
  it('has owner-specific deterministic ties and ignores malformed peer data',()=>{
    expect(allocateStorySchedule(auto(),['bad'], 'owner:a')).toEqual(allocateStorySchedule(auto(),[], 'owner:a'));
    const days=new Set(Array.from({length:30},(_,i)=>allocateStorySchedule(auto(),[],`owner:${i}`)!.days[0]));
    expect(days.size).toBe(7);
  });
  it('supports quarter/year intervals and the existing DST-safe slot engine',()=>{
    const s=allocateStorySchedule(auto('monthly',{month_interval:3}),[],'quarter')!;
    const slot=storySlot(s,new Date('2026-11-30T10:00:00Z'))!;
    expect(slot).toContain('2026-10-');
    expect(allocateStorySchedule(auto('monthly',{month_interval:12}),[],'year')!.month_interval).toBe(12);
    const weekly=allocateStorySchedule(auto(),[],'owner')!;
    expect(storySlot(weekly,new Date('2026-10-25T01:30:00Z'))).toBe(storySlot(weekly,new Date('2026-10-25T02:30:00Z')));
  });
});
