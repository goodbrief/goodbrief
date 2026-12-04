import { scheduleTimeZone } from "./cloudResources.js";
const DAY_MS=86400000;
const wallClock=new Intl.DateTimeFormat('en-GB',{timeZone:scheduleTimeZone,year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function parts(at:Date) {
  const p=wallClock.formatToParts(at);
  return ['year','month','day','hour','minute','second'].map(k=>Number(p.find(v=>v.type===k)!.value));
}
function wallMillis(at:Date) {
  const [y,m,d,h,min,s]=parts(at);
  return Date.UTC(y,m-1,d,h,min,s);
}
/** UTC fields of this Date represent local calendar fields, not a fire instant. */
export function scheduleWallClock(at: Date): Date {
  return new Date(wallMillis(at));
}
export function scheduleCalendarDate(at:Date):string {
  const [y,m,d]=parts(at);
  return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
}
/** Calendar arithmetic, not subtraction of 24-hour durations from UTC instants. */
export function shiftCalendarDate(date:string,days:number):string {
  return new Date(Date.parse(date+'T12:00:00Z')+days*DAY_MS).toISOString().slice(0,10);
}
export function calendarWeekday(date:string):number {
  return new Date(date+'T12:00:00Z').getUTCDay();
}
/** Stable local wall-clock slot resolved using the target date's IANA offset.
 * Fold: use the FIRST occurrence, so the repeated hour cannot create a new slot.
 * Gap: move forward to the first matching post-gap hour (02:00 becomes 03:00).
 * No offset from the caller's current date may enter this calculation. */
export function scheduledInstant(date:string,hour:number):Date {
  if(!Number.isInteger(hour)||hour<0||hour>23)throw new Error('Invalid recap schedule hour');
  const nominal=Date.parse(date+`T${String(hour).padStart(2,'0')}:00:00Z`);
  if(!Number.isFinite(nominal))throw new Error('Invalid recap schedule date');
  const offsets=new Set([-DAY_MS,0,DAY_MS].map(delta=>{
    const probe=nominal+delta;
    return wallMillis(new Date(probe))-probe;
  }));
  const candidates=[...offsets].map(offset=>new Date(nominal-offset)).sort((a,b)=>a.getTime()-b.getTime());
  const exact=candidates.find(at=>wallMillis(at)===nominal);
  if(exact)return exact;
  const afterGap=candidates.filter(at=>wallMillis(at)>nominal&&scheduleCalendarDate(at)===date)
    .sort((a,b)=>wallMillis(a)-wallMillis(b))[0];
  if(afterGap)return afterGap;
  throw new Error('Unable to resolve recap schedule');
}

// Preserve the calendar helpers imported by existing callers.
export { scheduleCalendarDate as zurichCalendarDate, scheduledInstant as zurichScheduledInstant };
