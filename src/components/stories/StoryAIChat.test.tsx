import {describe,it,expect,vi,beforeEach} from 'vitest';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import StoryAIChat from './StoryAIChat';
import {DEFAULT_RESEARCH_CONFIG,type Story} from '@/types/stories';
const mocks=vi.hoisted(()=>({save:vi.fn(),post:vi.fn(),del:vi.fn()}));
vi.mock('@/lib/storiesApi',()=>({updateStory:mocks.save}));
vi.mock('@/lib/http',()=>({http:{get:async()=>[],post:mocks.post,del:mocks.del}}));
vi.mock('sonner',()=>({toast:{success:vi.fn(),error:vi.fn()}}));
const story={id:'story-1',name:'Test watch',configVersion:4,researchConfig:DEFAULT_RESEARCH_CONFIG} as Story;
describe('Story editing chat',()=>{
  beforeEach(()=>{vi.clearAllMocks();Element.prototype.scrollIntoView=vi.fn();});
  async function propose(action='edit'){
    mocks.post.mockImplementation(async(url:string)=>url.endsWith('/propose')?{
      story_id:story.id,action,explanation:'Proposed change',expected_version:4,changes:{name:'Revised'},diff:[],
    }:{id:'message'});
    await screen.findByText('Edit story with chat');
    fireEvent.click(screen.getByText('Edit story with chat'));
    fireEvent.change(screen.getByPlaceholderText('Describe changes to "Test watch"…'),{target:{value:'Change the name'}});
    fireEvent.click(screen.getByLabelText('Send message'));
    await screen.findByText('Review proposed action');
  }
  it('does not mutate settings before explicit confirmation',async()=>{
    render(<StoryAIChat story={story} articles={[]}/>);
    await propose();
    expect(mocks.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Apply changes'));
    await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith('story-1',{name:'Revised',expected_version:4}));
  });
  it('clears a proposal when navigating to another story',async()=>{
    const view=render(<StoryAIChat story={story} articles={[]}/>);
    await propose();
    view.rerender(<StoryAIChat story={{...story,id:'story-2'}} articles={[]}/>);
    await waitFor(()=>expect(screen.queryByText('Apply changes')).toBeNull());
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it('requires the typed name and a second confirmation before deletion',async()=>{
    render(<StoryAIChat story={story} articles={[]}/>);
    await propose('delete');
    expect(screen.getByText('Delete permanently')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Type “Test watch” to confirm deletion'),{target:{value:'Test watch'}});
    const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
    fireEvent.click(screen.getByText('Delete permanently'));
    expect(mocks.del).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByText('Delete permanently'));
    await waitFor(()=>expect(mocks.del).toHaveBeenCalledWith('/api/stories/story-1'));
    confirm.mockRestore();
  });
});
