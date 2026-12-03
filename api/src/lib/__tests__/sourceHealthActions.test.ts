import {describe,it,expect} from 'vitest';
import {healthActionOutcome} from '../sourceHealthActions.js';
const base={event:'retry',kind:'newsletter',target_exists:true,created_at:'2026-10-22T20:00:00Z',state:'retrying'};
describe('Action outcomes',()=>{
 it('distinguishes queued, claimed, recovered, zero-listing and deduplicated email results',()=>{
  expect(healthActionOutcome({...base,processing_status:'failed'}).status).toBe('queued');
  expect(healthActionOutcome({...base,processing_status:'processing'}).status).toBe('processing');
  expect(healthActionOutcome({...base,processing_status:'done',listing_count:2}).label).toContain('2 listings');
  expect(healthActionOutcome({...base,processing_status:'done',listing_count:0}).label).toContain('no property listings');
  expect(healthActionOutcome({...base,processing_status:'skipped'}).label).toContain('duplicate skipped');
 });
 it('does not treat an older success as the outcome of a newer retry',()=>{
  const row={...base,kind:'podcast',last_success_at:'2026-10-21T20:00:00Z'};
  expect(healthActionOutcome(row).pending).toBe(true);
  expect(healthActionOutcome({...row,last_success_at:'2026-10-22T21:00:00Z'}).status).toBe('completed');
  expect(healthActionOutcome({...row,state:'suspended',last_attempt_at:'2026-10-22T21:00:00Z'}).status).toBe('failed');
  expect(healthActionOutcome({...row,processing_status:'mapping'}).status).toBe('processing');
 });
 it('never confuses a free availability probe with a recovered processing job',()=>{
  expect(healthActionOutcome({...base,kind:'feed',event:'check',last_success_at:'2026-10-22T21:00:00Z'}).label).toContain('successful feed sync');
  expect(healthActionOutcome({...base,event:'check',probe_at:'2026-10-21T21:00:00Z',probe_result:'reachable'}).pending).toBe(true);
  expect(healthActionOutcome({...base,event:'check',probe_at:'2026-10-22T21:00:00Z',probe_result:'reachable'}).label).toContain('not a processing result');
 });
});
