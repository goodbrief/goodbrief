import {createHash} from 'node:crypto';
import {storySchedule,type StorySchedule} from './storyPolicy.js';

/** Allocate on save, not on every scheduler tick. Stored calendar slots remain
 * stable when peers are added/removed. Caller serializes each owner's writes.
 * No AI, global user scan, new queue, or change to run/lease identity. */
export function allocateStorySchedule(schedule:StorySchedule|null, peers:unknown[], seed:string, previous?:unknown):StorySchedule|null {
  if (!schedule || schedule.mode!=='auto') return schedule;
  let old:StorySchedule|null=null;
  try {old=storySchedule(previous);} catch { /* malformed legacy state cannot pin a new allocation */ }
  if (old?.mode==='auto' && old.frequency===schedule.frequency && old.month_interval===schedule.month_interval) {
    return {...schedule,days:[...old.days],day:old.day,monthly_type:'day_of_month'};
  }
  const size=schedule.frequency==='weekly'?7:28,loads=Array(size).fill(0) as number[];
  const calendarYear=new Date().getUTCFullYear();
  for (const raw of peers) {
    let peer:StorySchedule|null;
    try {peer=storySchedule(raw);} catch {continue;}
    if (!peer || peer.frequency!==schedule.frequency) continue;
    if (size===7) for (const day of new Set(peer.days)) loads[day]++;
    else if (peer.monthly_type==='day_of_month') loads[Math.min(28,peer.day)-1]+=1/peer.month_interval;
    else {
      // Fixed relative-weekday rules vary across months. Their date histogram
      // contributes expected occupancy rather than pretending they run on day1.
      for (let month=0;month<12;month+=peer.month_interval) {
        const last=new Date(Date.UTC(calendarYear,month+1,0)).getUTCDate();
        for(let day=1;day<=last;day++) {
          if(new Date(Date.UTC(calendarYear,month,day)).getUTCDay()!==peer.monthly_day_of_week)continue;
          if(peer.week_ordinal===-1?day+7<=last:Math.ceil(day/7)!==peer.week_ordinal)continue;
          loads[Math.min(28,day)-1]+=1/12;
        }
      }
    }
  }
  const offset=createHash('sha256').update(seed).digest().readUInt32BE(0)%size;
  let chosen=offset,best=Infinity;
  for(let i=0;i<size;i++) {
    const day=(offset+i)%size;
    // Prefer empty/least-loaded dates first, then spread their neighbours too.
    const proximity=loads.reduce((sum,load,j)=>{
      const distance=Math.min(Math.abs(day-j),size-Math.abs(day-j));
      return sum+load/((distance+1)**2);
    },0);
    const score=loads[day]+proximity/(10*size);
    if(score<best-1e-10){best=score;chosen=day;}
  }
  return {...schedule,days:size===7?[chosen]:schedule.days,day:size===28?chosen+1:schedule.day,monthly_type:'day_of_month'};
}
