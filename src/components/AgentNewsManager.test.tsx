import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AgentNewsManager from "./AgentNewsManager";
import { parseMarkdown, sanitizeHtml } from "@/lib/markdownUtils";
const { post, patch, remove, toast } = vi.hoisted(() => ({post:vi.fn(),patch:vi.fn(),remove:vi.fn(),toast:vi.fn()}));
vi.mock("@/lib/http", () => ({http:{post,patch}}));
vi.mock("@/lib/api", () => ({deleteFeed:remove,updateFeedSettings:patch}));
vi.mock("@/hooks/use-toast", () => ({useToast:()=>({toast})}));
vi.mock("./FeedRecapPolicy", () => ({default:()=> <div>Recap controls</div>}));
vi.mock("./SourceFollowingControl", () => ({default:()=> <div>Delivery controls</div>}));
beforeEach(()=>{vi.clearAllMocks();post.mockResolvedValue({});patch.mockResolvedValue({});remove.mockResolvedValue({});});
describe("Agent News manager", () => {
  it("creates a channel without a fake RSS URL or automatic sync",async()=>{
    const changed=vi.fn();
    render(<AgentNewsManager open onOpenChange={vi.fn()} feeds={[]} onFeedsChanged={changed} />);
    fireEvent.change(screen.getByLabelText("New channel name"),{target:{value:"Grok daily"}});
    fireEvent.click(screen.getByRole("button",{name:"Create channel"}));
    await waitFor(()=>expect(changed).toHaveBeenCalledOnce());
    expect(post).toHaveBeenCalledWith("/api/feeds",expect.objectContaining({title:"Grok daily",feed_type:"agent_news"}));
    expect(post).toHaveBeenCalledOnce();
  });
  it("keeps channel controls and permission instructions discoverable",()=>{
    render(<AgentNewsManager open onOpenChange={vi.fn()} feeds={[{id:"f",title:"Grok daily",url:"agent-news://f",category:"Agent News",icon:"🤖",feedType:"agent_news"}]} onFeedsChanged={vi.fn()} />);
    expect(screen.getByRole("link",{name:"MCP settings"})).toHaveAttribute("href","?panel=connections&sub=assistants");
    expect(screen.getByLabelText("Channel name: Grok daily")).toBeTruthy();
    expect(screen.getByLabelText("Delete Grok daily and history")).toBeTruthy();
    expect(screen.getByText("Delivery controls")).toBeTruthy();
    expect(screen.getByText("Recap controls")).toBeTruthy();
  });
  it("sanitizes Markdown reports at the rendering boundary",()=>{
    const rendered=sanitizeHtml(parseMarkdown('## Findings\n<script>alert(1)</script>\n[Bad](javascript:alert(1))\n<img src=x onerror="alert(1)">'));
    expect(rendered).toContain("<h2>Findings</h2>");
    expect(rendered).not.toContain("<script");
    expect(rendered).not.toContain("javascript:");
    expect(rendered).not.toContain("onerror");
  });
});
