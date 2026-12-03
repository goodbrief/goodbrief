import {beforeEach,describe,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),patch:vi.fn()}));
vi.mock('@/lib/http',()=>({http:mocks}));
import {updateStory,createStory,createStoryFromDraft} from './storiesApi';
const auto=JSON.stringify({frequency:'weekly',mode:'auto',hour:5});
describe('story Auto scheduling release compatibility',()=>{
  beforeEach(()=>{vi.clearAllMocks();mocks.post.mockResolvedValue({id:'created'});mocks.patch.mockResolvedValue({});});
  it('does not write Auto settings to an old/unreachable backend through any entry point',async()=>{
    mocks.get.mockRejectedValue(new Error('404'));
    await expect(updateStory('owned',{auto_enrich_schedule:auto})).rejects.toThrow('Nothing was saved');
    await expect(createStory('New','','',auto)).rejects.toThrow('Nothing was saved');
    await expect(createStoryFromDraft({auto_enrich_schedule:auto},[])).rejects.toThrow('Nothing was saved');
    expect(mocks.patch).not.toHaveBeenCalled();expect(mocks.post).not.toHaveBeenCalled();
  });
  it('requires explicit support, then uses the unchanged typed mutation',async()=>{
    mocks.get.mockResolvedValue({auto_spread:false});
    await expect(updateStory('owned',{auto_enrich_schedule:auto})).rejects.toThrow('Nothing was saved');
    mocks.get.mockResolvedValue({auto_spread:true,version:1});
    await updateStory('owned',{auto_enrich_schedule:auto,expected_version:3});
    expect(mocks.patch).toHaveBeenCalledExactlyOnceWith('/api/stories/owned',{auto_enrich_schedule:auto,expected_version:3});
  });
  it('keeps existing exact schedules, pause and unrelated edits usable',async()=>{
    await updateStory('owned',{auto_enrich_schedule:JSON.stringify({frequency:'weekly',days:[4]})});
    await updateStory('owned',{auto_enrich_schedule:null});
    await updateStory('owned',{name:'Rename'});
    expect(mocks.get).not.toHaveBeenCalled();expect(mocks.patch).toHaveBeenCalledTimes(3);
  });
});
