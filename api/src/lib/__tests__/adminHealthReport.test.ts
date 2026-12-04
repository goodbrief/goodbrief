import { afterEach,describe,it,expect,vi } from 'vitest';
import { adminReportText,adminHealthEmail,safeHealthLabel } from '../adminHealthReport.js';
import { isManagedSourceError } from '../managedSourceError.js';
const report={generated_at:'2026-10-22',since:'2026-07-24',totals:{users:3,sources:215,articles:218889,new_articles:500,read_events:31,recaps:90,database_bytes:2000000000},usage:[],issues:[{category:'database_contract',function_name:'fetch-feed',model:'not recorded',errors:5,failure_days:3,affected_users:2,first_seen:'2026-10-01',last_seen:'2026-10-22',latest_log_id:'log-1'}],coverage:{health_since:'2026-10-22'}};
afterEach(() => vi.unstubAllEnvs());
it("preserves the admin review link in text and HTML mail and honors APP_ORIGIN", () => {
  vi.stubEnv("NODE_ENV", "production");
  for (const [configured, expected] of [[undefined, "https://app.goodbrief.co"], ["", "https://app.goodbrief.co"], ["https://reader.example.com", "https://reader.example.com"]]) {
    vi.stubEnv("APP_ORIGIN", configured);
    const text = adminReportText(report);
    const mail = adminHealthEmail({ text });
    expect(mail.text.split("\n").at(-1)).toBe(`Full detail and refresh: ${expected}/?panel=admin`);
    expect(mail.html.match(/href="[^"]+"/g)).toEqual([`href="${expected}/?panel=admin"`]);
  }
});
describe('Admin housekeeping reports',()=>{
 it('produces actionable copy-ready facts, without claiming permanence or known costs',()=>{
  const text=adminReportText(report);expect(text).toContain('215 total');expect(text).toContain('PASTE-IN HANDOFF');expect(text).toContain('database schema');expect(text).toContain('Latest log ID: log-1');expect(text).toContain('not proof');expect(text).toContain('not an invoice');
 });
 it('escapes rendered mail and excludes suspicious model/feature labels',()=>{
  expect(safeHealthLabel('Bearer sensitive')).toBe('unattributed');expect(safeHealthLabel('sk-secret')).toBe('unattributed');expect(safeHealthLabel('google/gemini-3.8-flash')).toBe('google/gemini-3.8-flash');
  expect(adminHealthEmail({text:'<script>do not execute</script>'}).html).not.toContain('<script>');
 });
 it('never hides SQL, request schema or programming errors as routine source failures',()=>{
  expect(isManagedSourceError('sync-all-feeds','Feed sync returned 404')).toBe(true);
  expect(isManagedSourceError('fetch-feed','Batch upsert failed: column 404 does not exist')).toBe(false);
  expect(isManagedSourceError('fetch-feed','TypeError while parsing HTTP 403')).toBe(false);
  expect(isManagedSourceError('fetch-youtube-summary','Gemini error 429')).toBe(false);
  expect(isManagedSourceError('auth','HTTP 401')).toBe(false);
 });
});
