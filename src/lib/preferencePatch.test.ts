import { expect, it } from "vitest";
import { preferencePatch, rebaseRecapPatch } from "./preferencePatch";

it("sends just the changed model and prompt in server-merged groups", () => {
  const saved = {model_preferences:{first:"a", second:"b"}, custom_prompts:{first:"sample"}, top_stories_enabled:true};
  expect(preferencePatch(saved,{...saved,model_preferences:{first:"c",second:"b"},custom_prompts:{first:""}}))
    .toEqual({model_preferences:{first:"c"},custom_prompts:{first:""}});
});

it("preserves an intervening episode prompt edit when saving delivery", () => {
  const previous = {enabled:true, emailEnabled:false, customPrompt:"First"};
  const before = {youtube_episode_recap: previous};
  const latest = {youtube_episode_recap: {...previous, customPrompt:"Revised"}};
  const patch = preferencePatch(before,{youtube_episode_recap: {...previous,emailEnabled:true}});
  expect(rebaseRecapPatch(patch,before,latest)).toEqual({youtube_episode_recap:{...latest.youtube_episode_recap,emailEnabled:true}});
});
