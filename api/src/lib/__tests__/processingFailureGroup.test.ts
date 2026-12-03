import {describe,it,expect} from 'vitest';
import {processingFailureGroup} from '../processingFailureGroup.js';
describe('provider/key notification grouping',()=>{
 const error={provider:'gemini',status:429,credentialContext:{keyId:'own-gemini',model:'gemini-test',key:'private'}};
 it('groups explicit responses without retaining secrets and separates routes/models/outcomes',()=>{
  const key=processingFailureGroup(error,null,'retrying');expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(processingFailureGroup({...error,credentialContext:{...error.credentialContext,key:'different'}},null,'retrying')).toBe(key);
  expect(processingFailureGroup(error,{keyId:'own-gemini-grounding'},'retrying')).not.toBe(key);
  expect(processingFailureGroup(error,null,'stopped')).not.toBe(key);
 });
 it('never groups uncertain transport, publisher errors, validation failures or unknown keys',()=>{
  expect(processingFailureGroup(new Error('fetch failed 429'),null,'retrying')).toBeNull();
  expect(processingFailureGroup(error,{provider:'publisher'},'retrying')).toBeNull();
  expect(processingFailureGroup({...error,status:400},null,'retrying')).toBeNull();
  expect(processingFailureGroup({provider:'gemini',status:403},null,'retrying')).toBeNull();
 });
});
