import { scheduleTimeZone } from "./cloudResources.js";
/** Canonical contract for UI, MCP and scheduled story execution. No credentials. */
export interface StoryPolicy {
  sources: 'library' | 'web' | 'both';
  feed_ids: string[];
  tag_ids: string[];
  publication: 'material' | 'always';
  publish_updates: boolean;
  show_in_all: boolean;
  include_in_recaps: boolean;
  instructions: string;
  criteria: string;
  preferred_sources: string;
  model: string;
  search_model: string;
  max_searches: number;
  expires_at: string | null;
  milestones: string[];
}
export const DEFAULT_STORY_POLICY: StoryPolicy = {
  sources: 'library', feed_ids: [], tag_ids: [], publication: 'material',
  publish_updates: true, show_in_all: true, include_in_recaps: true,
  instructions: '', criteria: '', preferred_sources: '', model: '', search_model: '',
  max_searches: 2, expires_at: null, milestones: [],
};
export const STORY_POLICY_SCHEMA = { type: 'object', additionalProperties: false, properties: {
  sources: { type: 'string', enum: ['library','web','both'] },
  feed_ids: { type: 'array', maxItems: 100, items: { type: 'string', format: 'uuid' } },
  tag_ids: { type: 'array', maxItems: 100, items: { type: 'string', format: 'uuid' } },
  publication: { type: 'string', enum: ['material','always'] },
  publish_updates: { type: 'boolean' }, show_in_all: { type: 'boolean' }, include_in_recaps: { type: 'boolean' },
  instructions: { type: 'string', maxLength: 20000 }, criteria: { type: 'string', maxLength: 5000 },
  preferred_sources: { type: 'string', maxLength: 5000 },
  model: { type: 'string', maxLength: 200 }, search_model: { type: 'string', maxLength: 200 },
  max_searches: { type: 'integer', minimum: 1, maximum: 4 },
  max_output_tokens: { type: 'integer', minimum: 1000, maximum: 16000,deprecated:true,description:'Legacy field accepted for compatibility only; ignored. Story output uses the selected model’s own limit. Define the desired outcome in the monitoring prompt.' },
  milestones: {type:'array',maxItems:16,items:{type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,79}$'},description:'Optional one-time event IDs. When set, publish only newly verified milestones; a previously published ID can never alert again.'},
  expires_at: { type: ['string','null'], description: 'Optional ISO-8601 end time. No further scheduled research after this time.' },
} };
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function storyPolicy(raw: unknown): StoryPolicy {
  if (raw == null) return { ...DEFAULT_STORY_POLICY };
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('research_config must be an object');
  const input = raw as Record<string, unknown>;
  for (const key of Object.keys(input)) if (key!=='max_output_tokens'&&!(key in DEFAULT_STORY_POLICY)) throw new Error(`Unknown story setting: ${key}`);
  const {max_output_tokens:legacyOutputLimit,...settings}=input;
  if(legacyOutputLimit!==undefined&&(!Number.isInteger(legacyOutputLimit)||Number(legacyOutputLimit)<1000||Number(legacyOutputLimit)>16000))throw new Error('Invalid legacy max_output_tokens');
  const p = { ...DEFAULT_STORY_POLICY, ...settings } as StoryPolicy;
  if (!['library','web','both'].includes(p.sources) || !['material','always'].includes(p.publication)) throw new Error('Invalid story source/publication mode');
  for (const key of ['publish_updates','show_in_all','include_in_recaps'] as const) if (typeof p[key] !== 'boolean') throw new Error(`${key} must be boolean`);
  for (const key of ['feed_ids','tag_ids'] as const) {
    if (!Array.isArray(p[key]) || p[key].length > 100 || p[key].some(id => typeof id !== 'string' || !UUID.test(id))) throw new Error(`${key} must contain owned UUIDs`);
    p[key] = [...new Set(p[key])];
  }
  for (const [key,max] of Object.entries({instructions:20000,criteria:5000,preferred_sources:5000,model:200,search_model:200})) {
    if (typeof p[key] !== 'string' || p[key].length > max || p[key].includes('\0')) throw new Error(`Invalid ${key}`);
  }
  for (const key of ['model','search_model'] as const) if (p[key] && !/^(?:gemini-[a-z0-9.-]+|[a-z0-9~._-]+\/[a-z0-9~._:/-]+)$/i.test(p[key])) throw new Error(`Invalid ${key}`);
  if (!Number.isInteger(p.max_searches) || p.max_searches < 1 || p.max_searches > 4) throw new Error('max_searches must be 1–4');
  if(!Array.isArray(p.milestones)||p.milestones.length>16||p.milestones.some(id=>typeof id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(id)))throw new Error('Invalid milestone IDs');
  p.milestones=[...new Set(p.milestones)];
  if (p.expires_at !== null && (typeof p.expires_at !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(p.expires_at) || !Number.isFinite(Date.parse(p.expires_at)))) throw new Error('expires_at needs an ISO timestamp with timezone');
  return p;
}

export interface StorySchedule {
  mode?: 'auto' | 'fixed';
  frequency: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'once' | 'every_x_days';
  timezone: string; hour: number; days: number[]; day: number; at: string | null;
  every_x_days: number; reference_date: string;
  month_interval: number; monthly_type: 'day_of_month' | 'relative_weekday';
  week_ordinal: number; monthly_day_of_week: number;
}
export function storySchedule(raw: unknown, defaultZone = scheduleTimeZone): StorySchedule | null {
  if (raw == null || raw === '') return null;
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = {frequency:value}; } }
  if (!value || typeof value !== 'object') throw new Error('Invalid story schedule');
  const r = value as Partial<StorySchedule> & {day_of_week?: number; day_of_month?: number};
  const s: StorySchedule = { frequency:r.frequency, timezone:r.timezone || defaultZone, hour:r.hour ?? 5,
    ...(r.mode !== undefined ? {mode:r.mode} : {}),
    days:r.days ?? [r.day_of_week ?? 1], day:r.day ?? r.day_of_month ?? 1, at:r.at ?? null,
    every_x_days:r.every_x_days ?? 3, reference_date:r.reference_date ?? '2026-01-01',
    month_interval:r.month_interval ?? 1, monthly_type:r.monthly_type ?? 'day_of_month',
    week_ordinal:r.week_ordinal ?? 1, monthly_day_of_week:r.monthly_day_of_week ?? 6 };
  if (!['hourly','daily','weekly','monthly','once','every_x_days'].includes(s.frequency)) throw new Error('Unsupported story frequency');
  if (s.mode !== undefined && !['auto','fixed'].includes(s.mode)) throw new Error('Invalid schedule mode');
  if (s.mode === 'auto' && !['weekly','monthly'].includes(s.frequency)) throw new Error('Auto spread supports weekly or monthly intervals');
  try { new Intl.DateTimeFormat('en',{timeZone:s.timezone}).format(); } catch { throw new Error('Invalid timezone'); }
  if (!Number.isInteger(s.hour) || s.hour < 0 || s.hour > 23 || !Number.isInteger(s.day) || s.day < 1 || s.day > 31) throw new Error('Invalid schedule time');
  if (!Array.isArray(s.days) || !s.days.length || s.days.some(d=>!Number.isInteger(d)||d<0||d>6)) throw new Error('Choose weekdays 0–6');
  if (!Number.isInteger(s.every_x_days) || s.every_x_days < 1 || s.every_x_days > 365 || !/^\d{4}-\d{2}-\d{2}$/.test(s.reference_date)) throw new Error('Invalid day interval');
  if (!Number.isInteger(s.month_interval) || s.month_interval<1 || s.month_interval>12 || !['day_of_month','relative_weekday'].includes(s.monthly_type) || ![-1,1,2,3,4,5].includes(s.week_ordinal) || !Number.isInteger(s.monthly_day_of_week) || s.monthly_day_of_week<0 || s.monthly_day_of_week>6) throw new Error('Invalid monthly schedule');
  if (s.frequency === 'once' && (typeof s.at !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/.test(s.at) || !Number.isFinite(Date.parse(s.at)))) throw new Error('One-off schedule needs an ISO timestamp with timezone');
  return s;
}
function localParts(at: Date, timezone: string): number[] {
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:timezone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(at);
  return ['year','month','day','hour','minute'].map(k=>Number(parts.find(p=>p.type===k)?.value));
}
// Calendar slot identity, not elapsed hours. Daily DST gaps catch up after the
// skipped hour; folds use one wall-clock slot. Only the latest slot is dispatched.
export function storySlot(schedule: StorySchedule, now = new Date()): string | null {
  if (schedule.frequency === 'once') return Date.parse(schedule.at!) <= now.getTime() ? schedule.at : null;
  const [y,m,d,h] = localParts(now,schedule.timezone);
  if (schedule.frequency === 'hourly') return `${schedule.timezone}:${y}-${m}-${d}T${h}`;
  for (let back=0; back<400; back++) {
    const date = new Date(Date.UTC(y,m-1,d-back));
    const day = date.getUTCDate(), month = date.getUTCMonth();
    if (back===0 && h<schedule.hour) continue;
    if (schedule.frequency==='weekly' && !schedule.days.includes(date.getUTCDay())) continue;
    if (schedule.frequency==='monthly') {
      if (month % schedule.month_interval !== 0) continue; // Preserve legacy January-anchored intervals.
      const daysInMonth=new Date(Date.UTC(date.getUTCFullYear(),month+1,0)).getUTCDate();
      if (schedule.monthly_type==='relative_weekday') {
        if (date.getUTCDay()!==schedule.monthly_day_of_week) continue;
        if (schedule.week_ordinal===-1 ? day+7<=daysInMonth : Math.ceil(day/7)!==schedule.week_ordinal) continue;
      } else if (day!==Math.min(schedule.day,daysInMonth)) continue;
    }
    if (schedule.frequency==='every_x_days' && ((date.getTime()-Date.parse(schedule.reference_date))/86400000)%schedule.every_x_days!==0) continue;
    return `${schedule.timezone}:${date.toISOString().slice(0,10)}T${schedule.hour}`;
  }
  return null;
}
