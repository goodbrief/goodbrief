import {render,screen,cleanup,fireEvent} from '@testing-library/react';
import {afterEach,describe,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({get:vi.fn()}));
vi.mock('@/lib/http',()=>({http:{get:mocks.get}}));
import AdminIncidents from './AdminIncidents';
afterEach(()=>{cleanup();vi.resetAllMocks();});
describe('shared incident status',()=>{
  it('does not show a healthy status when the status call fails',async()=>{
    mocks.get.mockRejectedValue(new Error('offline'));
    render(<AdminIncidents onInspect={()=>{}}/>);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('No current actionable system incidents')).toBeNull();
  });
  it('shows actionable incidents and delivery state next to the exact log action',async()=>{
    mocks.get.mockResolvedValue({incidents:[{fingerprint:'1',operation:'story-research',category:'provider_contract',model:'model',status:'action_required',action:'Check the request schema',attempts:3,last_seen:'2026-10-23',latest_log_id:'log-1',email_status:'sent'}],notification_backlog:{blocked:1}});
    const inspect=vi.fn();render(<AdminIncidents onInspect={inspect}/>);
    expect(await screen.findByText('Email accepted by mail provider')).toBeTruthy();
    expect(screen.getByText(/notifications have an unresolved delivery problem/)).toBeTruthy();
    fireEvent.click(screen.getByText('Inspect log'));expect(inspect).toHaveBeenCalledWith('log-1');
  });
});
