import {describe,it,expect,vi,beforeEach} from 'vitest';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import StoryMonitoring from './StoryMonitoring';
import {DEFAULT_RESEARCH_CONFIG,type Story} from '@/types/stories';
const mocks=vi.hoisted(()=>({save:vi.fn(),post:vi.fn()}));
vi.mock('@/lib/firebase-auth',()=>({getIdToken:vi.fn(async()=> 'test-token')}));
vi.mock('@/lib/storiesApi',()=>({updateStory:mocks.save}));
vi.mock('@/lib/preferencesApi',async original=>({...await original<typeof import("@/lib/preferencesApi")>(),fetchUserPreferences:async()=>({model_preferences:{story_summary:'test/report-model'}}),fetchAISettingsDefaults:async()=>({models:{story_summary:'gemini-3.8-flash',dataset_enrichment:'gemini-3.8-flash',article_ai_chat:'gemini-3.8-flash'}})}));
vi.mock('@/lib/http',()=>({http:{post:mocks.post}}));
vi.mock('@/lib/api',()=>({fetchFeeds:async()=>[{id:'feed-1',title:'Chosen feed',feedType:'rss'}],fetchTags:async()=>[{id:'tag-1',name:'Research'}]}));
const story={id:'story-1',name:'Test watch',description:'A precise watch',icon:'📖',configVersion:4,researchConfig:DEFAULT_RESEARCH_CONFIG,autoEnrichSchedule:null} as Story;
describe('Story monitoring controls',()=>{
  beforeEach(()=>{vi.clearAllMocks();});
  it('reuses the full monitoring editor for an unsaved draft without an API write or check',async()=>{
    const create=vi.fn(),change=vi.fn();
    render(<StoryMonitoring story={{...story,autoEnrichSchedule:'{"frequency":"daily","hour":5,"timezone":"Europe/Zurich"}'}} onChanged={()=>{}} onDraftChange={change} onDraftSave={create}/>);
    expect(screen.queryByText('Check now')).toBeNull();
    expect(screen.getByLabelText('Hour')).toHaveValue(5);
    fireEvent.change(screen.getByLabelText('Monitoring prompt'),{target:{value:'My verbatim monitoring prompt'}});
    fireEvent.click(screen.getByText('Create story'));
    await waitFor(()=>expect(create).toHaveBeenCalledWith(expect.objectContaining({description:'My verbatim monitoring prompt'})));
    expect(mocks.save).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Report output-token limit')).toBeNull();
    expect(screen.getByText(/Length follows your prompt/)).toBeInTheDocument();
  });
  it('does not spend or save merely by opening controls',async()=>{
    render(<StoryMonitoring story={story} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    await screen.findByText('Chosen feed');
    expect(mocks.save).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
  });
  it('shares Auto/exact timing controls with the manager without changing legacy schedules on open',async()=>{
    render(<StoryMonitoring story={{...story,autoEnrichSchedule:JSON.stringify({frequency:'weekly',mode:'auto',days:[3],hour:5})}} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    expect(screen.getByLabelText('Timing')).toHaveValue('auto');
    expect(screen.queryByText('Days',{selector:'legend'})).toBeNull();
    fireEvent.change(screen.getByLabelText('Timing'),{target:{value:'fixed'}});
    expect(screen.getByLabelText('Wed')).toBeChecked();
    fireEvent.click(screen.getByText('Save monitoring'));
    await waitFor(()=>expect(mocks.save).toHaveBeenCalled());
    expect(JSON.parse(mocks.save.mock.calls[0][1].auto_enrich_schedule)).toMatchObject({mode:'fixed',days:[3]});
  });
  it('shows the saved inherited model and keeps overrides local to the story',async()=>{
    render(<StoryMonitoring story={story} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    await screen.findByText('Inherited: test/report-model');
    const overrides=screen.getAllByLabelText('Use a different model for this story');
    fireEvent.click(overrides[0]);
    expect(screen.getByDisplayValue('test/report-model')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Save monitoring'));
    await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith('story-1',expect.objectContaining({research_config:expect.objectContaining({model:'test/report-model',search_model:''})})));
  });
  it('preserves quarterly schedules and the selected legacy weekday on edits',async()=>{
    render(<StoryMonitoring story={{...story,autoEnrichSchedule:JSON.stringify({frequency:'monthly',month_interval:3,day_of_month:5,hour:7})}} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    expect(screen.getByLabelText('Every N months (from January)')).toHaveValue(3);
    fireEvent.click(screen.getByText('Save monitoring'));
    await waitFor(()=>expect(mocks.save).toHaveBeenCalled());
    expect(JSON.parse(mocks.save.mock.calls[0][1].auto_enrich_schedule)).toMatchObject({month_interval:3,day_of_month:5,hour:7});
  });
  it('disables feed and recap controls without publication',async()=>{
    render(<StoryMonitoring story={{...story,researchConfig:{...DEFAULT_RESEARCH_CONFIG,publish_updates:false}}} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    expect(screen.getByLabelText('Include updates in scheduled news recaps')).toBeDisabled();
    expect(screen.getByLabelText('Show updates in All Articles')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Create dated update articles'));
    expect(screen.getByLabelText('Include updates in scheduled news recaps')).not.toBeDisabled();
  });
  it('never carries an open editing draft to a different story',async()=>{
    const view=render(<StoryMonitoring story={story} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    fireEvent.change(screen.getByLabelText('Name'),{target:{value:'Unsaved first-story draft'}});
    view.rerender(<StoryMonitoring story={{...story,id:'story-2',name:'Second story',configVersion:7}} onChanged={()=>{}}/>);
    await waitFor(()=>expect(screen.queryByLabelText('Name')).toBeNull());
    fireEvent.click(screen.getByText('Monitoring'));
    expect(screen.getByLabelText('Name')).toHaveValue('Second story');
    fireEvent.click(screen.getByText('Save monitoring'));
    await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith('story-2',expect.objectContaining({name:'Second story',expected_version:7})));
  });
  it('saves explicit scope, schedule and expected version through the shared API',async()=>{
    render(<StoryMonitoring story={story} onChanged={()=>{}}/>);
    fireEvent.click(screen.getByText('Monitoring'));
    fireEvent.change(screen.getByLabelText('Sources'),{target:{value:'both'}});
    fireEvent.click(await screen.findByLabelText('Chosen feed'));
    fireEvent.click(screen.getByLabelText('Run on a schedule'));
    fireEvent.click(screen.getByText('Save monitoring'));
    await waitFor(()=>expect(mocks.save).toHaveBeenCalledWith('story-1',expect.objectContaining({
      expected_version:4,research_config:expect.objectContaining({sources:'both',feed_ids:['feed-1']}),auto_enrich_schedule:expect.any(String),
    })));
  });
});
