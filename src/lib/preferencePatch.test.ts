import { expect, it } from "vitest";
import { preferencePatch, rebaseRecapPatch } from "./preferencePatch";

it("sends just the changed model and prompt in server-merged groups", () => {
  const saved = {model_preferences:{first:"a", second:"b"}, custom_prompts:{first:"sample"}, top_stories_enabled:true};
  expect(preferencePatch(saved,{...saved,model_preferences:{first:"c",second:"b"},custom_prompts:{first:""}}))
    .toEqual({model_preferences:{first:"c"},custom_prompts:{first:""}});
});

it("preserves an intervening schedule change and a newly added edition on a legacy delivery save", () => {
  const daily = {enabled:true, emailEnabled:false, schedule:{hour:8,days:[]}};
  const before = {recaps:{daily}};
  const latest = {recaps:{daily:{...daily,schedule:{hour:9,days:[1]}}, extra:{enabled:false}}};
  const patch = preferencePatch(before,{recaps:{daily:{...daily,emailEnabled:true}}});
  expect(rebaseRecapPatch(patch,before,latest)).toEqual({recaps:{...latest.recaps,daily:{...latest.recaps.daily,emailEnabled:true}}});
});

it("deletes only the custom edition removed in the draft", () => {
  const daily = {enabled:true}, removed = {enabled:false,isCustom:true};
  expect(rebaseRecapPatch({recaps:{daily}},{recaps:{daily,removed}},{recaps:{daily,removed,extra:daily}}))
    .toEqual({recaps:{daily,extra:daily}});
});
