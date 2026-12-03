import { fireEvent,render,screen,waitFor } from "@testing-library/react";
import { beforeEach,describe,expect,it,vi } from "vitest";
import XSourceControls from "./XSourceControls";
import type { Feed } from "@/types/rss";
const {patch,get,toast}=vi.hoisted(()=>({patch:vi.fn(),get:vi.fn(),toast:vi.fn()}));
vi.mock("@/lib/api",()=>({patchExtractionConfig:patch}));
vi.mock("@/lib/http",()=>({http:{get}}));
vi.mock("@/hooks/use-toast",()=>({useToast:()=>({toast})}));
const feed:Feed={id:"source",title:"AI & LLMs",url:"x-news://AI",category:"X",icon:"",feedType:"x",feedSubtype:"news",extractionConfig:{max_results:50}};
beforeEach(()=>{vi.clearAllMocks();patch.mockResolvedValue(undefined);get.mockResolvedValue({rows:[]});});
const open=()=>fireEvent.click(screen.getByText("Sync & API usage"));
describe("X source cost controls",()=>{
  it("preserves legacy cadence and result count, and saves explicit changes as a merge",async()=>{
    const changed=vi.fn();render(<XSourceControls feed={feed} onFeedsChanged={changed}/>);open();
    await waitFor(()=>expect(screen.getByRole("button",{name:"Save X settings"})).toBeEnabled());
    expect(screen.getByLabelText("X sync frequency for AI & LLMs")).toHaveValue("hourly");
    expect(screen.getByText(/50-story limit is unchanged/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("X sync frequency for AI & LLMs"),{target:{value:"twice_daily"}});
    fireEvent.change(screen.getByLabelText("X News coverage for AI & LLMs"),{target:{value:"recent"}});
    fireEvent.click(screen.getByRole("button",{name:"Save X settings"}));
    await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
    expect(patch).toHaveBeenCalledWith("source",{x_polling:{frequency:"twice_daily",hours:[5,16]},news_freshness:"recent"});
  });
  it("shows observed counts, not a misleading dollar bill",async()=>{
    get.mockResolvedValue({rows:[{requests:4,failures:1,news:100,posts:5,users:2,media:1,new_articles:10,updated_articles:2,unchanged_articles:88}]});
    render(<XSourceControls feed={feed} onFeedsChanged={vi.fn()}/>);open();
    await screen.findByText("100 News objects · 5 posts · 2 users · 1 media returned");
    expect(screen.getByText("10 added · 2 updated · 88 already stored unchanged")).toBeInTheDocument();
    expect(screen.getByText(/not unique billable units/)).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith("/api/feeds/x/usage",{query:{days:30,feed_id:"source"}});
  });
  it("prevents duplicate hours and keeps failed saves retryable",async()=>{
    render(<XSourceControls feed={feed} onFeedsChanged={vi.fn()}/>);open();
    await waitFor(()=>expect(screen.getByRole("button",{name:"Save X settings"})).toBeEnabled());
    fireEvent.change(screen.getByLabelText("X sync frequency for AI & LLMs"),{target:{value:"twice_daily"}});
    fireEvent.change(screen.getByLabelText("X check 2 hour for AI & LLMs"),{target:{value:"5"}});
    expect(screen.getByRole("button",{name:"Save X settings"})).toBeDisabled();
    fireEvent.change(screen.getByLabelText("X check 2 hour for AI & LLMs"),{target:{value:"18"}});
    patch.mockRejectedValue(new Error("Offline"));
    fireEvent.click(screen.getByRole("button",{name:"Save X settings"}));
    await waitFor(()=>expect(toast).toHaveBeenCalledWith(expect.objectContaining({title:"Could not save X settings"})));
    expect(screen.getByRole("button",{name:"Save X settings"})).not.toBeDisabled();
  });
  it("does not save before API readiness is confirmed",()=>{
    get.mockReturnValue(new Promise(()=>{}));
    render(<XSourceControls feed={feed} onFeedsChanged={vi.fn()}/>);open();
    fireEvent.click(screen.getByRole("button",{name:"Save X settings"}));
    expect(screen.getByRole("button",{name:"Save X settings"})).toBeDisabled();
    expect(patch).not.toHaveBeenCalled();
  });
  it("explains an older backend and enables saving after a successful refresh",async()=>{
    get.mockRejectedValueOnce(Object.assign(new Error("Not found"),{status:404}));
    render(<XSourceControls feed={feed} onFeedsChanged={vi.fn()}/>);open();
    await screen.findByText(/These controls need the updated GoodBrief API/);
    expect(screen.getByRole("button",{name:"Save X settings"})).toBeDisabled();
    fireEvent.click(screen.getByRole("button",{name:"Save X settings"}));
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Refresh"}));
    await waitFor(()=>expect(screen.getByRole("button",{name:"Save X settings"})).toBeEnabled());
    expect(screen.queryByText(/These controls need the updated GoodBrief API/)).not.toBeInTheDocument();
  });
});
