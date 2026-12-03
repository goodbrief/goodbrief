import {describe,it,expect,vi} from 'vitest';
import {render,screen} from '@testing-library/react';
import StoryActivity from './StoryActivity';
vi.mock('@/lib/http',()=>({http:{get:async()=>({runs:[{
  id:'run',story_id:'story',story_name:'Watch',created_at:'2026-10-22T17:00:00Z',
  status:'quiet',result:{reason:'No material change',calls:7,searches:3,coverage:{research_time_limited:true}},
}],next_before:null})}}));
describe('story activity coverage',()=>{
  it('makes bounded coverage visible without calling a completed check a failure',async()=>{
    render(<StoryActivity storyId="story"/>);
    expect(await screen.findByText(/Research reached its time budget/)).toBeInTheDocument();
    expect(screen.queryByText('Check failed')).toBeNull();
  });
});
