import {describe,it,expect,vi} from 'vitest';
import {render,screen,within} from '@testing-library/react';
import StoryActivity from './StoryActivity';
vi.mock('@/lib/http',()=>({http:{get:async()=>({runs:[{
  id:'run',story_id:'story',story_name:'Watch',created_at:'2026-10-22T17:00:00Z',
  status:'quiet',result:{reason:'Baseline confirmed',calls:7,searches:3,coverage:{research_time_limited:true}},
},{
  id:'partial',story_id:'story',story_name:'Watch',created_at:'2026-10-23T17:00:00Z',
  status:'quiet',result:{reason:'Partial check with verification gaps.',coverage:{research_partial:true}},
}],next_before:null})}}));
describe('story activity coverage',()=>{
  it('makes bounded coverage visible without calling a completed check a failure',async()=>{
    render(<StoryActivity storyId="story"/>);
    expect(await screen.findByText(/Research reached its time budget/)).toBeInTheDocument();
    expect(screen.queryByText('Check failed')).toBeNull();
    expect(screen.getByText('No material change')).toBeInTheDocument();
  });
  it('labels quiet partial checks and explains their coverage gaps',async()=>{
    render(<StoryActivity storyId="story"/>);
    const row=(await screen.findByText('Partial check')).closest('article')!;
    expect(within(row).getByText('Some requested checks could not be verified.')).toBeInTheDocument();
    expect(within(row).queryByText('No material change')).toBeNull();
  });
});
