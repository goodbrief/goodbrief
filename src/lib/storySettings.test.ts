import {describe,it,expect,vi} from 'vitest';
import {AI_FEATURES} from './preferencesApi';
vi.mock('@/lib/firebase-auth',()=>({getIdToken:vi.fn(async()=> 'test-token')}));
describe('story settings contract',()=>{
  it('keeps saved IDs while presenting current editable model roles',()=>{
    for(const [id,label] of [['story_summary','Planning & reports'],['dataset_enrichment','Web research & chart lookups']]){
      const feature=AI_FEATURES.find(f=>f.id===id)!;
      expect(feature.label).toContain(label);
      expect(feature.customizable).toBe(true);
    }
  });
  it('describes conditional story search and confirmation-only edits',()=>{
    const feature=AI_FEATURES.find(f=>f.id==='article_ai_chat')!;
    expect(feature.contextDescription).toContain('GoodBrief-only does not search');
    expect(feature.contextDescription).toContain('nothing is applied without confirmation');
    expect(feature.contextDescription).not.toContain('Every response');
  });
});
