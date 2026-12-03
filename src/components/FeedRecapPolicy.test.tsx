import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import FeedRecapPolicy from "./FeedRecapPolicy";
import type { Feed } from "@/types/rss";
const { save, toast }=vi.hoisted(()=>({save:vi.fn(),toast:vi.fn()}));
vi.mock("@/lib/api",()=>({updateFeedSettings:save}));
vi.mock("@/hooks/use-toast",()=>({useToast:()=>({toast})}));
const feed:Feed={id:"source",title:"Research",url:"agent-news://source",category:"Agent News",icon:"🤖",feedType:"agent_news"};
beforeEach(()=>{vi.clearAllMocks();save.mockResolvedValue(undefined);});
describe("shared recap controls",()=>{
  it.each(["agent_news","rss","x","newsletter","youtube","podcast","publication","crawler","notes","web","polymarket"] as const)("exposes priority and placement for %s",type=>{
    render(<FeedRecapPolicy feed={{...feed,feedType:type}} onFeedsChanged={vi.fn()}/>);
    expect(screen.getByLabelText("Recap priority")).toHaveValue("normal");
    expect(screen.getByLabelText("Recap placement")).toHaveValue("topics");
  });
  it("persists only the changed field and restores saved state on remount",async()=>{
    const changed=vi.fn();const view=render(<FeedRecapPolicy feed={feed} onFeedsChanged={changed}/>);
    fireEvent.change(screen.getByLabelText("Recap priority"),{target:{value:"high"}});
    await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledWith("source",{recap_priority:"high"});
    fireEvent.change(screen.getByLabelText("Recap placement"),{target:{value:"research"}});
    await waitFor(()=>expect(changed).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith("source",{recap_placement:"research"});
    view.rerender(<FeedRecapPolicy feed={{...feed,recapPriority:"high",recapPlacement:"research"}} onFeedsChanged={changed}/>);
    expect(screen.getByLabelText("Recap placement")).toHaveValue("research");
  });
  it("rolls back a failed save, and exclusion hides controls without erasing policy",async()=>{
    save.mockRejectedValueOnce(new Error("Offline"));
    const changed=vi.fn();const view=render(<FeedRecapPolicy feed={feed} onFeedsChanged={changed}/>);
    fireEvent.change(screen.getByLabelText("Recap placement"),{target:{value:"research"}});
    await waitFor(()=>expect(toast).toHaveBeenCalledWith(expect.objectContaining({title:"Update failed"})));
    expect(screen.getByLabelText("Recap placement")).toHaveValue("topics");expect(changed).not.toHaveBeenCalled();
    view.rerender(<FeedRecapPolicy feed={{...feed,includeInRecaps:false,recapPriority:"high"}} onFeedsChanged={changed}/>);
    expect(screen.queryByLabelText("Recap priority")).toBeNull();
    view.rerender(<FeedRecapPolicy feed={{...feed,includeInRecaps:true,recapPriority:"high"}} onFeedsChanged={changed}/>);
    expect(screen.getByLabelText("Recap priority")).toHaveValue("high");
  });
});
