import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import {useEffect,useState} from 'react';
import {DEFAULT_RESEARCH_CONFIG} from '@/types/stories';
const mocks=vi.hoisted(()=>({post:vi.fn(),create:vi.fn()}));
vi.mock('@/lib/http',()=>({http:{post:mocks.post}}));
vi.mock('@/lib/storiesApi',()=>({createStoryFromDraft:mocks.create}));
vi.mock('./StoryMonitoring',()=>({default:function MockStoryMonitoring({story,onDraftChange,onDraftSave}:React.ComponentProps<typeof import("./StoryMonitoring").default>){
  const [prompt,setPrompt]=useState(story.description);
  useEffect(()=>setPrompt(story.description),[story.configVersion]);
  return <div><label>Monitoring prompt<textarea value={prompt} onChange={e=>{setPrompt(e.target.value);onDraftChange({description:e.target.value});}}/></label>
    <button onClick={()=>onDraftSave({description:prompt})}>Create story</button></div>;
}}));
import StorySetupChat from './StorySetupChat';
const draft={name:'Tyres',description:'Exact reviewed prompt',icon:'📖',story_type:'narrative',metric_config:null,
  auto_enrich_schedule:'{"frequency":"daily","hour":5,"timezone":"Europe/Zurich"}',research_config:{...DEFAULT_RESEARCH_CONFIG}};
beforeEach(()=>{vi.clearAllMocks();mocks.post.mockResolvedValue({action:'edit',explanation:'Draft ready',suggestions:['Swiss stock only'],draft});mocks.create.mockResolvedValue({id:'created'});});
afterEach(cleanup);
describe('Story setup uses Edit chat with explicit creation',()=>{
  it('makes no AI call on open and supports writing the prompt directly',()=>{
    render(<StorySetupChat onCreated={vi.fn()} onCancel={vi.fn()}/>);
    expect(mocks.post).not.toHaveBeenCalled();expect(mocks.create).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Write it myself'));
    expect(screen.getByLabelText('Monitoring prompt')).toBeTruthy();
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('shows the actual prompt and saves user edits, not an unseen generated version',async()=>{
    const created=vi.fn();render(<StorySetupChat onCreated={created} onCancel={vi.fn()}/>);
    fireEvent.change(screen.getByLabelText('What would you like to follow?'),{target:{value:'Watch Swiss tyres'}});
    fireEvent.click(screen.getByText('Prepare draft'));
    expect(await screen.findByDisplayValue('Exact reviewed prompt')).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Monitoring prompt'),{target:{value:'My final exact text'}});
    fireEvent.click(screen.getByText('Create story'));
    await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({description:'My final exact text',research_config:expect.objectContaining({sources:'library'})}),[
      {role:'user',content:'Watch Swiss tyres'},{role:'assistant',content:'Draft ready'}
    ]));
    expect(created).toHaveBeenCalledWith({id:'created'});
  });
  it('sends clickable replies and manually edited draft context without creating',async()=>{
    render(<StorySetupChat onCreated={vi.fn()} onCancel={vi.fn()}/>);
    fireEvent.change(screen.getByLabelText('What would you like to follow?'),{target:{value:'Tyres'}});
    fireEvent.click(screen.getByText('Prepare draft'));
    await screen.findByDisplayValue('Exact reviewed prompt');
    fireEvent.change(screen.getByLabelText('Monitoring prompt'),{target:{value:'Preserve my baseline CHF 232.77'}});
    fireEvent.click(screen.getByText('Swiss stock only'));
    await waitFor(()=>expect(mocks.post).toHaveBeenLastCalledWith('/api/stories/draft/propose',expect.objectContaining({
      request:'Swiss stock only',draft:expect.objectContaining({description:'Preserve my baseline CHF 232.77'}),messages:expect.any(Array)
    })));
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('retains the request and manual path when AI fails',async()=>{
    mocks.post.mockRejectedValue(new Error('Add your own key'));
    render(<StorySetupChat onCreated={vi.fn()} onCancel={vi.fn()}/>);
    fireEvent.change(screen.getByLabelText('What would you like to follow?'),{target:{value:'Keep this request'}});
    fireEvent.click(screen.getByText('Prepare draft'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Add your own key');
    expect(screen.getByDisplayValue('Keep this request')).toBeTruthy();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
