import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,describe,it,expect,vi} from 'vitest';
import {DEFAULT_RESEARCH_CONFIG} from '@/types/stories';
const mocks=vi.hoisted(()=>({post:vi.fn(),create:vi.fn()}));
vi.mock('@/lib/http',()=>({http:{post:mocks.post}}));
vi.mock('@/lib/firebase-auth',()=>({getIdToken:vi.fn(async()=> 'test-token')}));
vi.mock('@/lib/storiesApi',()=>({createStoryFromDraft:mocks.create,updateStory:vi.fn()}));
vi.mock('@/lib/api',()=>({fetchFeeds:async()=>[],fetchTags:async()=>[]}));
vi.mock('@/lib/preferencesApi',async original=>({...await original<typeof import("@/lib/preferencesApi")>(),fetchUserPreferences:async()=>({}),fetchAISettingsDefaults:async()=>({models:{}})}));
import StorySetupChat from './StorySetupChat';
afterEach(cleanup);
describe('Setup chat and the real shared Monitoring editor',()=>{
  it('keeps direct edits when refining, and saves the final visible configuration',async()=>{
    const draft={name:'Swiss availability',description:'AI draft',icon:'📖',story_type:'narrative',metric_config:null,
      auto_enrich_schedule:JSON.stringify({frequency:'weekly',hour:5,days:[4],timezone:'Europe/Zurich'}),research_config:{...DEFAULT_RESEARCH_CONFIG,sources:'both'}};
    mocks.post.mockResolvedValueOnce({action:'edit',explanation:'Draft ready',suggestions:[],draft});
    mocks.create.mockResolvedValue({id:'new-story'});
    render(<StorySetupChat onCreated={vi.fn()} onCancel={vi.fn()}/>);
    fireEvent.change(screen.getByLabelText('What would you like to follow?'),{target:{value:'Track Swiss availability weekly, using my library and the web'}});
    fireEvent.click(screen.getByText('Prepare draft'));
    await screen.findByDisplayValue('AI draft');
    expect(screen.getByLabelText('Sources')).toHaveValue('both');
    expect(screen.getByLabelText('Frequency')).toHaveValue('weekly');
    expect(screen.getByLabelText('Hour')).toHaveValue(5);
    fireEvent.change(screen.getByLabelText('Monitoring prompt'),{target:{value:'Keep exact size 235/40 R19 96Y'}});
    fireEvent.change(screen.getByLabelText('What counts as a material change?'),{target:{value:'Orderable, shipping included'}});
    mocks.post.mockImplementationOnce(async(_path,body)=>({action:'edit',explanation:'Refined without losing the baseline',suggestions:[],draft:{...body.draft,description:body.draft.description+'; confirmed stock only'}}));
    fireEvent.change(screen.getByLabelText('Refine with Edit chat'),{target:{value:'Require confirmed stock too'}});
    fireEvent.click(screen.getByText('Propose changes'));
    await screen.findByDisplayValue('Keep exact size 235/40 R19 96Y; confirmed stock only');
    expect(screen.getByLabelText('What counts as a material change?')).toHaveValue('Orderable, shipping included');
    fireEvent.click(screen.getByText('Create story'));
    await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      description:'Keep exact size 235/40 R19 96Y; confirmed stock only',
      research_config:expect.objectContaining({sources:'both',criteria:'Orderable, shipping included'})
    }),expect.arrayContaining([{role:'user',content:'Require confirmed stock too'}])));
  });
});
