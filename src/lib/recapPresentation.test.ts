import { describe, expect, it } from "vitest";
import { recapTitle, recapLabel, recapPreview } from "./recapPresentation";
describe("Feed-style recap titles and previews", () => {
  it("labels tests beside the usual title without confusing them with real briefings", () => {
    const d={digestType:"evening",isTest:true,data:{text:"",refs:[]}};
    expect(recapTitle(d)).toBe("Evening recap");
    expect(recapLabel(d)).toBe("Test recap · Does not affect scheduled briefings");
    expect(recapLabel({...d,isTest:false})).toBe("Daily briefing");
  });
  it("never mislabels a saved custom schedule as an evening recap", () => {
    const d={digestType:"custom-startups",data:{text:"",refs:[]}};
    expect(recapTitle(d)).toBe("Custom recap");
    expect(recapLabel(d)).toBe("Custom briefing");
    expect(recapTitle({...d,data:{...d.data,title:"Swiss startups"}})).toBe("Swiss startups");
  });
  it("uses the episode title, not the hidden article ID stored in custom_prompt", () => {
    const d={digestType:"podcast_episode", customPrompt:"internal-article-id", data:{text:"", refs:[{title:"Energy in Europe",source:"My show"}]}};
    expect(recapTitle(d)).toBe("Energy in Europe");
    expect(recapLabel(d)).toBe("My show · Episode brief");
  });
  it("keeps previews short without changing the saved report", () => {
    const text="## Heading\n**Section**\nOne\nTwo\nThree\nFour";
    expect(recapPreview(text)).toBe("One Two Three");
    expect(text).toContain("Four");
    expect(recapTitle({digestType:"morning",data:{text,refs:[]}})).toBe("Morning briefing");
  });
});
