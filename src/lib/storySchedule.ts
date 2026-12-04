import { scheduleTimeZone } from "@/lib/scheduleTimeZone";
export interface StorySchedule {
  frequency: string;
  hour?: number;
  timezone?: string;
  mode?: string;
  days?: number[];
  day?: number;
  day_of_week?: number;
  monthly_type?: string;
  month_interval?: number;
  week_ordinal?: number;
  monthly_day_of_week?: number;
  day_of_month?: number;
  every_x_days?: number;
  reference_date?: string;
  at?: string;
}

/** Display the canonical story schedule, including pre-workspace field names. */
export function formatStorySchedule(raw: unknown, defaultZone = scheduleTimeZone): string {
  if (!raw) return 'Manual checks';
  try {
    const s: StorySchedule = typeof raw === 'string' ? JSON.parse(raw) : raw as StorySchedule;
    const zone = s.timezone || defaultZone;
    new Intl.DateTimeFormat('en', { timeZone: zone });
    const hour = s.hour ?? 5;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error();
    const time = String(hour).padStart(2, '0') + ':00';
    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const weekday = (n: number) => { if (!days[n]) throw new Error(); return days[n]; };
    const auto=s.mode==='auto';
    let label: string;
    switch (s.frequency) {
      case 'hourly': return 'Every hour · ' + zone;
      case 'daily': label = 'Daily'; break;
      case 'weekly': {
        if(auto && !s.days) {label='Weekly (day assigned on save)';break;}
        const chosen = s.days ?? [s.day_of_week ?? 1];
        if (!Array.isArray(chosen) || !chosen.length) throw new Error();
        label = chosen.map(weekday).join(', '); break;
      }
      case 'monthly': {
        const interval = s.month_interval ?? 1;
        label = interval === 1 ? 'Monthly' : 'Every ' + interval + ' months (from January)';
        if(auto && s.day===undefined) {label+=' (day assigned on save)';break;}
        if (s.monthly_type === 'relative_weekday') {
          const ordinal = s.week_ordinal ?? 1;
          const ordinals: Record<number,string> = {1:'first',2:'second',3:'third',4:'fourth',5:'fifth',[-1]:'last'};
          if (!ordinals[ordinal]) throw new Error();
          label += ' · ' + ordinals[ordinal] + ' ' + weekday(s.monthly_day_of_week ?? 6);
        } else label += ' · day ' + (s.day ?? s.day_of_month ?? 1);
        break;
      }
      case 'every_x_days': label = 'Every ' + (s.every_x_days ?? 3) + ' days from ' + (s.reference_date ?? '2026-01-01'); break;
      case 'once': {
        if (!s.at || !Number.isFinite(Date.parse(s.at))) throw new Error();
        return 'Once · ' + new Intl.DateTimeFormat('en-GB', {timeZone:zone,dateStyle:'medium',timeStyle:'short'}).format(new Date(s.at)) + ' · ' + zone;
      }
      default: throw new Error();
    }
    return (auto?'Auto spread · ':'') + label + ' at ' + time + ' · ' + zone;
  } catch { return 'Schedule needs review'; }
}
