import { describe, it, expect } from 'vitest';
import { formatStorySchedule } from './storySchedule';
describe('story schedule labels', () => {
  it('shows Auto spread with the actual assigned day or an honest unsaved state',()=>{
    expect(formatStorySchedule({mode:'auto',frequency:'weekly',days:[3],hour:5})).toBe('Auto spread · Wed at 05:00 · Europe/Zurich');
    expect(formatStorySchedule({mode:'auto',frequency:'monthly',day:18})).toContain('Auto spread · Monthly · day 18');
    expect(formatStorySchedule({mode:'auto',frequency:'weekly'})).toContain('day assigned on save');
  });
  it('shows multi-day schedules and their timezone', () => {
    expect(formatStorySchedule({frequency:'weekly',days:[1,4],hour:9,timezone:'Europe/Madrid'})).toBe('Mon, Thu at 09:00 · Europe/Madrid');
  });
  it('preserves legacy quarterly and relative weekday details', () => {
    expect(formatStorySchedule(JSON.stringify({frequency:'monthly',month_interval:3,day_of_month:5,hour:7}))).toBe('Every 3 months (from January) · day 5 at 07:00 · Europe/Zurich');
    expect(formatStorySchedule({frequency:'monthly',monthly_type:'relative_weekday',week_ordinal:-1,monthly_day_of_week:5})).toContain('last Fri');
  });
  it('shows one-off and interval dates rather than pretending they are daily', () => {
    expect(formatStorySchedule({frequency:'once',at:'2027-01-04T05:00:00+01:00'})).toContain('4 Jan 2027, 05:00');
    expect(formatStorySchedule({frequency:'every_x_days',every_x_days:4,reference_date:'2026-10-22'})).toContain('Every 4 days from 2026-10-22');
    expect(formatStorySchedule('broken')).toBe('Schedule needs review');
    expect(formatStorySchedule(null)).toBe('Manual checks');
  });
});
