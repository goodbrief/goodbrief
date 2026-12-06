import {beforeEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import StoryManager from './StoryManager';
import type {Story} from '@/types/stories';
const mocks=vi.hoisted(()=>({save:vi.fn(),toast:vi.fn()}));
vi.mock('@/lib/storiesApi',()=>({updateStory:mocks.save,deleteStory:vi.fn()}));
vi.mock('@/hooks/use-toast',()=>({useToast:()=>({toast:mocks.toast})}));
const story={id:'a',name:'Long watch',description:'A long description '.repeat(20),icon:'📖',configVersion:3,
  archived:false,autoEnrichSchedule:JSON.stringify({frequency:'monthly',day:25,hour:8,timezone:'Europe/Zurich'})} as Story;
const mount=(s=story)=>render(<MemoryRouter><StoryManager stories={[s]} onStoriesChanged={vi.fn()}/></MemoryRouter>);
describe('Manage Stories schedule controls',()=>{
  beforeEach(()=>{vi.clearAllMocks();mocks.save.mockResolvedValue(undefined);});
  it('keeps the real schedule separate from the truncated description, never hardcoding Daily',()=>{
    mount();expect(screen.getByTestId('story-schedule-status')).toHaveTextContent('Monthly · day 25 at 08:00');
    expect(screen.getByTestId('story-schedule-status').closest('p')).not.toHaveClass('truncate');
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('quick-saves an explicit Auto interval with optimistic version fencing',async()=>{
    mount();fireEvent.change(screen.getByLabelText('Interval for Long watch'),{target:{value:'weekly'}});
    await waitFor(()=>expect(mocks.save).toHaveBeenCalledTimes(1));
    const [id,patch]=mocks.save.mock.calls[0];expect(id).toBe('a');expect(patch.expected_version).toBe(3);
    expect(JSON.parse(patch.auto_enrich_schedule)).toMatchObject({mode:'auto',frequency:'weekly',hour:8,timezone:'Europe/Zurich'});
  });
  it('retains exact user choices and exposes a visible error on failed saves',async()=>{
    mount();fireEvent.click(screen.getByLabelText('Edit schedule for Long watch'));
    expect(screen.getByLabelText('Timing')).toHaveValue('fixed');
    fireEvent.change(screen.getByLabelText('Day of month'),{target:{value:'17'}});
    mocks.save.mockRejectedValueOnce(new Error('Story changed; reload before saving'));
    fireEvent.click(screen.getByText('Save schedule'));
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Day of month')).toHaveValue(17);
    expect(JSON.parse(mocks.save.mock.calls[0][1].auto_enrich_schedule).day).toBe(17);
  });
  it('allows Auto and exact timing to be chosen without running research',()=>{
    mount();fireEvent.click(screen.getByLabelText('Edit schedule for Long watch'));
    fireEvent.change(screen.getByLabelText('Timing'),{target:{value:'auto'}});
    expect(screen.queryByLabelText('Day of month')).toBeNull();
    fireEvent.change(screen.getByLabelText('Timing'),{target:{value:'fixed'}});
    expect(screen.getByLabelText('Day of month')).toHaveValue(25);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('pauses without deleting and does not label manual watches as daily',async()=>{
    mount({...story,autoEnrichSchedule:null});expect(screen.getByTestId('story-schedule-status')).toHaveTextContent('Manual checks');
    fireEvent.change(screen.getByLabelText('Interval for Long watch'),{target:{value:'monthly'}});
    await waitFor(()=>expect(mocks.save).toHaveBeenCalled());
    expect(JSON.parse(mocks.save.mock.calls[0][1].auto_enrich_schedule)).toMatchObject({frequency:'monthly',mode:'auto',hour:5});
  });
});
