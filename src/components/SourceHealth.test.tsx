import { render,screen,fireEvent,waitFor,cleanup,within,act } from '@testing-library/react';
import { afterEach,beforeEach,describe,it,expect,vi } from 'vitest';
const mocks=vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),patch:vi.fn(),toast:vi.fn()}));
vi.mock('@/lib/http',()=>({http:{get:mocks.get,post:mocks.post,patch:mocks.patch}}));
vi.mock('@/hooks/use-toast',()=>({useToast:()=>({toast:mocks.toast})}));
import SourceHealth from './SourceHealth';
const source={id:'one',title:'Quiet newsletter',feed_type:'newsletter',work_key:'sync:one',version:2,state:'healthy',quiet:true,expected_days:45,paused:false};
const snapshot={settings:{cadence:'quarterly',auto_apply:true},feeds:[source],stats:{articles:1,marked_read:0,recaps:0},work:[],events:[],stories:[],usage:[],reports:[],coverage:{}};
beforeEach(()=>{vi.resetAllMocks();mocks.get.mockResolvedValue(snapshot);mocks.post.mockResolvedValue({results:[{status:'applied'}]});mocks.patch.mockResolvedValue({ok:true});});
afterEach(()=>{cleanup();vi.useRealTimers();});
describe('Source Health review',()=>{
 it('returns to Settings independently of closing the dialog',async()=>{
  const onBack=vi.fn(),onClose=vi.fn();render(<SourceHealth onClose={onClose} onChanged={vi.fn()} onBack={onBack}/>);
  await screen.findByText('Quiet newsletter');fireEvent.click(screen.getByRole('button',{name:'Back to Settings'}));
  expect(onBack).toHaveBeenCalledOnce();expect(onClose).not.toHaveBeenCalled();
 });
 it('edits newsletter arrival expectations without resubmitting an internal URL',async()=>{
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);await screen.findByText('Quiet newsletter');
  fireEvent.click(screen.getByRole('button',{name:'Edit source / timing'}));
  expect(screen.queryByLabelText('Source URL')).toBeNull();
  fireEvent.change(screen.getByLabelText('Expected arrival interval'),{target:{value:'60'}});
  fireEvent.click(screen.getByRole('button',{name:'Save source changes'}));
  await waitFor(()=>expect(mocks.patch).toHaveBeenCalledWith('/api/feeds/one',{extraction_config_patch:{expected_interval_days:60}}));
 });
 it('shows silent newsletters without automatically stopping them',async()=>{
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);
  expect(await screen.findByText('Quiet newsletter')).toBeTruthy();expect(screen.getByText(/No new content received for over 45 days/)).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();expect(mocks.patch).not.toHaveBeenCalled();
  expect((screen.getByLabelText('Review email interval') as HTMLSelectElement).value).toBe('quarterly');
 });
 it('uses an explicit review and confirmation before pausing a source',async()=>{
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);await screen.findByText('Quiet newsletter');
  fireEvent.change(screen.getByLabelText('Decision for Quiet newsletter'),{target:{value:'stop'}});
  fireEvent.click(screen.getByRole('button',{name:'Review 1 decisions'}));expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Confirm decisions'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledWith('/api/source-health/decisions',{decisions:[{key:'sync:one',version:2,action:'stop'}],confirm_paid_retry:false}));
 });
 it('filters nested failed episodes with their source and shows age and totals',async()=>{
  mocks.get.mockResolvedValue({...snapshot,feeds:[source,{id:'pod',title:'My show',feed_type:'podcast',needs_attention:false,total_items:42,summarized_items:39,processing_failures:3,work_key:'sync:pod',version:0}],
   work:[{feed_id:'pod',kind:'podcast',target_id:'ep',title:'Old episode',published_at:'2026-01-01',work_key:'podcast:ep',version:1,historical:true,diagnostic:'Quota was reached on the last attempt.',retry_blocked_reason:'Older episode; open to retry manually.'}]});
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);
  await screen.findByText('Quiet newsletter');expect(screen.queryByText('Old episode')).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'All sources (2)'}));
  const show=screen.getByRole('article',{name:'My show'});expect(within(show).getByText('Old episode')).toBeTruthy();
  expect(show.textContent).toContain('42');expect(show.textContent).toContain('39');expect(show.textContent).toContain('Published:');
  expect(within(show).queryByRole('option',{name:'Allow one processing retry'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'Stopped (0)'}));expect(screen.queryByText('Old episode')).toBeNull();
 });
 it('selects recommendations without applying them, preserves custom choices, and reviews named decisions',async()=>{
  mocks.get.mockResolvedValue({...snapshot,feeds:[{...source,recommendation:{action:'keep'}},{...source,id:'two',work_key:'sync:two',title:'Broken RSS',recommendation:{action:'check'},can_probe:true}]});
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);await screen.findByText('Quiet newsletter');
  fireEvent.change(screen.getByLabelText('Decision for Quiet newsletter'),{target:{value:'stop'}});
  fireEvent.click(screen.getByRole('button',{name:'Select recommended actions (2)'}));
  expect((screen.getByLabelText('Decision for Quiet newsletter') as HTMLSelectElement).value).toBe('stop');
  expect((screen.getByLabelText('Decision for Broken RSS') as HTMLSelectElement).value).toBe('check');
  expect(mocks.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Review 2 decisions'}));
  expect(screen.getByRole('list',{name:'Decisions to apply'}).textContent).toContain('Broken RSS');
 });
 it('requires quota approval for a recommended processing retry and lists the affected episode',async()=>{
  mocks.get.mockResolvedValue({...snapshot,feeds:[{id:'pod',title:'Current show',feed_type:'podcast',needs_attention:true,processing_failures:1,current_processing_failures:1}],
   work:[{feed_id:'pod',kind:'podcast',target_id:'ep',title:'Latest failed episode',work_key:'podcast:ep',version:3,needs_attention:true,can_retry:true,recommendation:{action:'retry',label:'Retry'}}]});
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);await screen.findByText('Current show');
  fireEvent.click(screen.getByRole('button',{name:'Select recommended actions (1)'}));
  fireEvent.click(screen.getByRole('button',{name:'Review 1 decisions'}));
  expect((screen.getByRole('button',{name:'Confirm decisions'}) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText('I approve provider quota use for the selected recovery attempts.'));
  fireEvent.click(screen.getByRole('button',{name:'Confirm decisions'}));
  await waitFor(()=>expect(mocks.post).toHaveBeenCalledWith('/api/source-health/decisions',{decisions:[{key:'podcast:ep',version:3,action:'retry'}],confirm_paid_retry:true}));
 });
 it('refreshes pending outcomes without overwriting preference drafts and stops when complete',async()=>{
  vi.useFakeTimers();
  const action={id:'a',kind:'newsletter',source_type:'newsletter',source_title:'Example newsletter',feed_id:'one',title:'Retry email',event:'retry',created_at:'2026-10-22T20:00:00Z',outcome:{status:'queued',pending:true,label:'Retry queued'}};
  mocks.get.mockResolvedValue({...snapshot,actions:[action]});
  await act(async()=>{render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);});
  fireEvent.change(screen.getByLabelText('Review email interval'),{target:{value:'monthly'}});
  mocks.get.mockResolvedValue({...snapshot,actions:[{...action,outcome:{status:'completed',pending:false,label:'Recovered · 1 listing'}}]});
  await act(async()=>{await vi.advanceTimersByTimeAsync(30000);});
  expect(screen.getByText('Recovered · 1 listing')).toBeTruthy();
  expect((screen.getByLabelText('Review email interval') as HTMLSelectElement).value).toBe('monthly');
  expect(mocks.get).toHaveBeenCalledTimes(2);
  await act(async()=>{await vi.advanceTimersByTimeAsync(60000);});
  expect(mocks.get).toHaveBeenCalledTimes(2);expect(mocks.post).not.toHaveBeenCalled();
 });
 it('saves only the selected cadence and automatic cleanup option',async()=>{
  render(<SourceHealth onClose={vi.fn()} onChanged={vi.fn()}/>);await screen.findByText('Quiet newsletter');
  fireEvent.change(screen.getByLabelText('Review email interval'),{target:{value:'monthly'}});
  fireEvent.click(screen.getByRole('button',{name:'Save preferences'}));
  await waitFor(()=>expect(mocks.patch).toHaveBeenCalledWith('/api/source-health/settings',{cadence:'monthly',auto_apply:true}));
 });
});
