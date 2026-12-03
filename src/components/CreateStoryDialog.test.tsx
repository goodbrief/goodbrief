import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({create:vi.fn(),toast:vi.fn()}));
vi.mock('@/lib/storiesApi',()=>({createStory:mocks.create}));
vi.mock('@/hooks/use-toast',()=>({useToast:()=>({toast:mocks.toast})}));
import CreateStoryDialog from './CreateStoryDialog';
vi.mock('./stories/StorySetupChat',()=>({default:()=> <div>Shared setup and edit assistant</div>}));
beforeEach(()=>{vi.clearAllMocks();mocks.create.mockResolvedValue({id:'s',name:'My watch'});});
afterEach(cleanup);
describe('Shared story creation',()=>{
 it('starts with the shared setup chat rather than a hidden prompt generator',async()=>{
  render(<CreateStoryDialog open onOpenChange={vi.fn()} onCreated={vi.fn()}/>);
  expect(screen.getByRole('heading',{name:'New story'})).toBeTruthy();
  expect((screen.getByLabelText('Starting setup') as HTMLSelectElement).value).toBe('follow');
  expect(screen.getByText('Shared setup and edit assistant')).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
 });
 it('discussion is a no-schedule starting setup, not a different destination',async()=>{
  render(<CreateStoryDialog open onOpenChange={vi.fn()} onCreated={vi.fn()}/>);
  fireEvent.change(screen.getByLabelText('Starting setup'),{target:{value:'chat'}});
  fireEvent.change(screen.getByPlaceholderText('e.g. Ask about climate policy, Startup ideas…'),{target:{value:'My watch'}});
  fireEvent.click(screen.getByRole('button',{name:'Create story'}));
  await waitFor(()=>expect(mocks.create).toHaveBeenCalledWith('My watch','','💬',undefined,'chat'));
 });
});
