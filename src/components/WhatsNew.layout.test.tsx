import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
const mocks=vi.hoisted(()=>({get:vi.fn(),post:vi.fn(),patch:vi.fn(),assert:vi.fn(),toast:vi.fn()}));
vi.mock("@/lib/http",()=>({http:{get:mocks.get,post:mocks.post,patch:mocks.patch}}));
vi.mock("@/lib/api",()=>({assertDigestRunSucceeded:mocks.assert,digestRunIsPending:(data: import("@/lib/api").DigestRunResponse) =>data?.results?.some((r) =>['queued','running'].includes(r.status))}));
vi.mock("@/lib/preferencesApi",()=>({saveUserPreferences:vi.fn().mockResolvedValue(undefined)}));
vi.mock("@/lib/recapAudio",()=>({reconcileRecapAudio:vi.fn()}));
vi.mock("@/hooks/use-toast",()=>({useToast:()=>({toast:mocks.toast})}));
import WhatsNew from "./WhatsNew";
const row={audio:[{kind:"read_aloud",ready:false,in_progress:false}],id:"brief",digest_type:"morning",created_at:"2026-11-06T06:00:00Z",read_at:"2026-11-06T07:00:00Z",article_count:3,content:JSON.stringify({text:"## Heading\nOne\nTwo\nThree\nOnly in full report",refs:[]})};
const open=(url="/?view=whatsnew")=>render(<MemoryRouter initialEntries={[url]}><AppRouteProvider><WhatsNew/></AppRouteProvider></MemoryRouter>);
beforeEach(()=>{vi.clearAllMocks();mocks.patch.mockReset();mocks.get.mockResolvedValue([row]);mocks.post.mockResolvedValue({results:[{status:"ok"}]});vi.stubGlobal("IntersectionObserver",class{observe(){}disconnect(){}});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
describe("What's New feed layout",()=>{
  const location = (city: string) => [{ city, days: [{ label: "Mon", min: 1, max: 4, emoji: "☀️" }] }];
  const quotes = (label: string) => [{ label, price: "10", timeframe: "1d", change1: null }];
  const weather = location("Legacy forecast"), stocks = quotes("Legacy quote");
  it.each(["list", "permalink"])("renders the stored module order around prose in the %s", async view => {
    const widgets = [
      { key: "last", renderer: "weather", placement: "end", data: location("Closing forecast") },
      { key: "first", renderer: "markets", placement: "header", data: quotes("Opening quote") },
      { key: "after", renderer: "markets", placement: "after_body", data: quotes("Later quote") },
      { key: "second", renderer: "weather", placement: "header", data: location("Opening forecast") },
      { key: "body", renderer: "markets", placement: "body", data: quotes("Body quote") },
    ];
    const saved = { ...row, read_at: null, content: JSON.stringify({ text: "Module prose", refs: [], widgets, weather, stocks }) };
    mocks.get.mockResolvedValue(view === "list" ? [saved] : saved);
    open(view === "list" ? "/" : "/?digest=brief");
    await screen.findByText("Opening quote");
    const sequence = ["Opening quote", "Opening forecast", "Module prose", "Body quote", "Later quote", "Closing forecast"];
    sequence.slice(1).forEach((label, index) => {
      expect(screen.getByText(sequence[index]).compareDocumentPosition(screen.getByText(label)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
    expect(screen.queryByText("Legacy forecast")).toBeNull();
    expect(screen.queryByText("Legacy quote")).toBeNull();
  });
  it.each(["legacy", "imported", "empty"])("renders the %s snapshot after prose in legacy order", async mode => {
    const widgets = mode === "empty" ? [] : [
      { key: "weather", renderer: "weather", placement: "after_body", data: weather },
      { key: "markets", renderer: "markets", placement: "after_body", data: stocks },
    ];
    const content = JSON.stringify({ text: "Sample prose", refs: [], weather, stocks, ...(mode === "legacy" ? {} : { widgets }) });
    mocks.get.mockResolvedValue([{ ...row, content, read_at: null }]);
    open();
    const prose = await screen.findByText("Sample prose");
    if (mode !== "empty") {
      const forecast = screen.getByText("Legacy forecast");
      expect(prose.compareDocumentPosition(forecast) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(forecast.compareDocumentPosition(screen.getByText("Legacy quote")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } else {
      expect(screen.queryByText("Legacy forecast")).toBeNull();
      expect(screen.queryByText("Legacy quote")).toBeNull();
    }
  });
  it('reports queued custom work as pending, never as completed or failed',async()=>{
    mocks.post.mockResolvedValueOnce({results:[{status:'queued'}]});
    open();await screen.findByRole('button',{name:'Morning briefing'});
    fireEvent.click(screen.getByRole('button',{name:'Custom recap'}));
    fireEvent.change(screen.getByRole('textbox'),{target:{value:'Swiss economy'}});
    fireEvent.click(screen.getByRole('button',{name:'Generate custom recap'}));
    await waitFor(()=>expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({title:'Custom recap is running'})));
    expect(mocks.assert).not.toHaveBeenCalled();
  });
  it("identifies a test beside its normal recap title without hiding the saved content",async()=>{
    mocks.get.mockResolvedValue([{...row,is_test:true}]);
    open();await screen.findByRole("button",{name:"Morning briefing"});
    expect(screen.getByText("Test recap · Does not affect scheduled briefings")).toBeInTheDocument();
  });
  it("has no run/generate-now button and never generates merely on opening",async()=>{
    open();await screen.findByRole("button",{name:"Morning briefing"});
    expect(screen.queryByRole("button",{name:/Generate now|Run recap|Run now/})).toBeNull();
    expect(screen.getByRole("button",{name:"Custom recap"})).toBeInTheDocument();
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it("automatically expands unread recaps without marking them read or reordering",async()=>{
    mocks.get.mockResolvedValue([row,{...row,id:"unread",digest_type:"evening",read_at:null}]);
    open();
    const read=await screen.findByRole("button",{name:"Morning briefing"}), unread=screen.getByRole("button",{name:"Evening recap"});
    expect(read).toHaveAttribute("aria-expanded","false");expect(unread).toHaveAttribute("aria-expanded","true");
    expect(read.compareDocumentPosition(unread)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("Unread")).toBeInTheDocument();expect(mocks.patch).not.toHaveBeenCalled();
  });
  it("saves collapsed unread recaps as read and reopens saved reads collapsed",async()=>{
    mocks.get.mockResolvedValue([{...row,read_at:null}]);
    mocks.patch.mockResolvedValue({id:row.id,read_at:row.read_at});
    const view=open();const title=await screen.findByRole("button",{name:"Morning briefing"});
    fireEvent.click(screen.getByRole("button",{name:"Collapse"}));
    await waitFor(()=>expect(mocks.patch).toHaveBeenCalledWith("/api/digests/brief/read",{is_read:true},{timeoutMs:10000}));
    expect(await screen.findByRole("button",{name:"Mark unread: Morning briefing"})).toBeInTheDocument();
    expect(title).toHaveAttribute("aria-expanded","false");
    view.unmount();mocks.get.mockResolvedValue([row]);open();
    expect(await screen.findByRole("button",{name:"Morning briefing"})).toHaveAttribute("aria-expanded","false");
  });
  it("supports read/unread without hiding the current report and shows save failures honestly",async()=>{
    mocks.get.mockResolvedValue([{...row,read_at:null}]);mocks.patch.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({id:row.id,read_at:row.read_at}).mockResolvedValueOnce({id:row.id,read_at:null});
    open();await screen.findByRole("button",{name:"Morning briefing"});
    fireEvent.click(screen.getByRole("button",{name:"Mark read: Morning briefing"}));
    await waitFor(()=>expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({variant:"destructive"})));
    expect(screen.getByText("Unread")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button",{name:"Mark read: Morning briefing"}));
    fireEvent.click(await screen.findByRole("button",{name:"Mark unread: Morning briefing"}));
    expect(await screen.findByRole("button",{name:"Mark read: Morning briefing"})).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Morning briefing"})).toHaveAttribute("aria-expanded","true");
  });
  it("uses a full-width flat row with an expandable preview",async()=>{
    const view=open();
    const title=await screen.findByRole("button",{name:"Morning briefing"});
    expect(title).toHaveAttribute("aria-expanded","false");
    expect(screen.queryByText("Only in full report")).toBeNull();
    expect(view.container.querySelector('[data-digest-id="brief"]')).toHaveClass("border-b");
    expect(view.container.querySelector(".max-w-3xl")).toBeNull();
    fireEvent.click(title);
    expect(screen.getByText("Only in full report")).toBeInTheDocument();
    expect(title).toHaveAttribute("aria-expanded","true");
    expect(screen.getByRole("button",{name:"Generate read-aloud episode"})).toBeInTheDocument();
  });
  it("requests filtered pages from the server and discards a late previous filter",async()=>{
    let resolve!:(rows: (typeof row & { custom_prompt?: string })[])=>void;
    mocks.get.mockImplementation((_url:string,opts: { query?: { kind?: string } })=>opts?.query?.kind==="episodes"?new Promise(r=>{resolve=r;}):Promise.resolve([row]));
    open();await screen.findByRole("button",{name:"Morning briefing"});
    fireEvent.click(screen.getByRole("button",{name:"Episode briefs"}));
    await waitFor(()=>expect(mocks.get).toHaveBeenCalledWith("/api/digests",{query:{limit:15,kind:"episodes"}}));
    fireEvent.click(screen.getByRole("button",{name:"All"}));
    await screen.findByRole("button",{name:"Morning briefing"});
    // The old filtered response must not overwrite the newer All destination.
    await act(async()=>{resolve([{...row,id:"episode",digest_type:"podcast_episode",custom_prompt:"article-id",content:JSON.stringify({text:"Podcast content",refs:[{title:"Energy outlook",source:"My show"}]})}]);});
    expect(screen.getByRole("button",{name:"Morning briefing"})).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Energy outlook"})).toBeNull();
  });
  it("keeps the custom composer out of the feed until requested",async()=>{
    open();await screen.findByRole("button",{name:"Morning briefing"});
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"Custom recap"}));
    fireEvent.change(screen.getByRole("textbox"),{target:{value:"Swiss economy"}});
    fireEvent.change(screen.getByRole("combobox"),{target:{value:"72"}});
    fireEvent.click(screen.getByRole("button",{name:"Generate custom recap"}));
    await waitFor(()=>expect(mocks.post).toHaveBeenCalledWith("/api/digests/generate",{force:true,customPrompt:"Swiss economy",lookbackHours:72}));
    await waitFor(()=>expect(screen.queryByRole("dialog")).toBeNull());
  });
});
