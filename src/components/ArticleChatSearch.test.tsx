import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SearchResultsView from "./SearchResultsView";
import ArticleNotesPanel from "./ArticleNotesPanel";
import type { Article } from "@/types/rss";
import { searchArticles } from "@/lib/api";
import { http } from "@/lib/http";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";

vi.mock("@/lib/http", () => ({ http: { get: vi.fn(async (_path: string, opts: { query?: { kind?: string } }) => opts?.query?.kind === "ai_chat" ? [
  {id:"question",content:'__ai_chat__{"role":"user","text":"Earlier question"}'},
  {id:"reply",content:'__ai_chat__{"role":"assistant","text":"Matching answer"}'},
] : []), post: vi.fn() } }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => ({id:"owner"}) }));
vi.mock("@/lib/firebase-auth", () => ({ getCurrentUser: () => ({id:"owner"}) }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const article = {id:"article",feedId:"feed",feedTitle:"Example",title:"Example article",url:"https://example.com/a",publishedAt:"2026-09-09T10:00:00Z",excerpt:"Article excerpt",tags:[],isRead:false,isStarred:false,content:""} as Article;

describe("article chat search results", () => {
  it('distinguishes loading/errors from an empty result and keeps usable rows during preview failure',()=>{
    const props={articles:[] as Article[],feeds:[],tags:[],navOrder:[],navHidden:[],selectedArticleId:null,onSelectArticle:vi.fn(),onToggleStar:vi.fn()};
    const retry=vi.fn();const {rerender}=render(<SearchResultsView {...props} searching />);
    expect(screen.getByRole('status').textContent).toContain('Searching your library');expect(screen.queryByText('No results found')).toBeNull();
    rerender(<SearchResultsView {...props} error="Search took too long" onRetry={retry} />);
    expect(screen.getByRole('alert').textContent).toContain('Search took too long');expect(screen.queryByText('No results found')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Retry search'}));expect(retry).toHaveBeenCalledOnce();
    rerender(<SearchResultsView {...props} articles={[article]} previewError onRetry={retry} />);
    expect(screen.getByText('Example article')).toBeTruthy();expect(screen.getByRole('status').textContent).toContain('Some match previews');
  });
  it("labels file matches with the filename and opens the correct file destination",()=>{
    const onSelect=vi.fn();
    render(<SearchResultsView articles={[{...article,searchMatches:[{kind:"attachment",attachmentId:"file-1",attachmentName:"Research.pdf",parts:[{text:"Skalar",match:true}]}]}]} feeds={[]} tags={[]} navOrder={[]} navHidden={[]} selectedArticleId={null} onSelectArticle={onSelect} onToggleStar={()=>{}} />);
    expect(screen.getByText(/Matched in File · Research.pdf/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Open File match in Example article"}));
    expect(onSelect).toHaveBeenCalledWith("article",null,"file-1");
  });
  it("interleaves source types by date and shows safe highlighted match locations", async () => {
    const kinds = ["title","summary","excerpt","content","article","transcript","chat"];
    vi.mocked(http.post).mockResolvedValueOnce(kinds.map((kind,i) => ({
      id:`hit-${i}`,feed_id:`feed-${i % 2}`,feed_type:i % 2 ? "newsletter" : "rss",
      title:`Result ${i}`,published_at:`2026-09-0${i+1}T10:00:00Z`,
      search_matches:[{kind,messageId:kind === "chat" ? "reply" : undefined,role:"assistant",
        parts:[{text:'<img src=x onerror=alert(1)> ',match:false},{text:'Skalar',match:true}]}],
    })));
    const results = await searchArticles("Skalar");
    const onSelect = vi.fn();
    const {container} = render(<SearchResultsView articles={results} feeds={[]} tags={[]} navOrder={[]} navHidden={[]} selectedArticleId={null} onSelectArticle={onSelect} onToggleStar={() => {}} />);
    expect(screen.getAllByRole("heading",{level:3}).map(h => h.textContent)).toEqual(["Result 6","Result 5","Result 4","Result 3","Result 2","Result 1","Result 0"]);
    expect(container.querySelectorAll("mark")).toHaveLength(7);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/Newest first/)).toBeTruthy();
    for (const label of ["Title","AI summary","Excerpt","Full text","Article text","Podcast transcript","Chat"]) {
      expect(screen.getByText(new RegExp(`Matched in ${label}`))).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button",{name:"Open matching chat message in Result 6"}));
    expect(onSelect).toHaveBeenLastCalledWith("hit-6","reply");
    fireEvent.click(screen.getByRole("button",{name:"Open Title match in Result 0"}));
    expect(onSelect).toHaveBeenLastCalledWith("hit-0",null);
    fireEvent.click(screen.getByRole("button",{name:"Newsletters"}));
    expect(screen.getAllByRole("heading",{level:3}).map(h => h.textContent)).toEqual(["Result 5","Result 3","Result 1"]);
  });
  it("preserves a chat-only match from the search API through the result card", async () => {
    vi.mocked(http.post).mockResolvedValueOnce([{
      id:"limetax",feed_id:"feed",title:"Limetax receives funding",
      url:"https://example.com/limetax",published_at:article.publishedAt,
      excerpt:"Funding news",content:"Limetax article body",feed_type:"rss",
      chat_match:{messageId:"reply",role:"assistant",snippet:"Skalar is another company in this sector."},
    }]);
    const results = await searchArticles("Skalar");
    expect(http.post).toHaveBeenCalledWith("/api/articles/search", {query:"Skalar",limit:50,light:true,defer_matches:true}, {signal:undefined,timeoutMs:25000});
    expect(results[0].chatMatch?.messageId).toBe("reply");
    expect(results[0].contentLoaded).toBe(false);
    const onSelect = vi.fn();
    render(<SearchResultsView articles={results} feeds={[]} tags={[]} navOrder={[]} navHidden={[]} selectedArticleId={null} onSelectArticle={onSelect} onToggleStar={() => {}} />);
    expect(screen.getByText("Limetax receives funding")).toBeTruthy();
    expect(screen.getByText(/Chat match · AI reply/)).toBeTruthy();
    expect(screen.getByText(/Skalar is another company/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", {name:"Open matching chat message in Limetax receives funding"}));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("limetax");
  });
  it("labels the match, escapes untrusted snippets, and opens its parent article", () => {
    const onSelect = vi.fn();
    const {container} = render(<SearchResultsView articles={[{...article,chatMatch:{messageId:"reply",role:"assistant",snippet:'<img src=x onerror="alert(1)"> matched text'}}]} feeds={[]} tags={[]} navOrder={[]} navHidden={[]} selectedArticleId={null} onSelectArticle={onSelect} onToggleStar={() => {}} />);
    expect(screen.getByText(/Chat match · AI reply/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/<img src=x/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"Open matching chat message in Example article"}));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("article");
  });
  it("does not label normal article matches as chats", () => {
    render(<SearchResultsView articles={[article]} feeds={[]} tags={[]} navOrder={[]} navHidden={[]} selectedArticleId={null} onSelectArticle={() => {}} onToggleStar={() => {}} />);
    expect(screen.queryByText(/Chat match/)).toBeNull();
  });
  it("opens and focuses the matching persisted message after loading", async () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype,"scrollIntoView",{value:scroll,configurable:true});
    render(<MemoryRouter><AppRouteProvider><ArticleNotesPanel articleId="article" article={article} targetMessageId="reply" /></AppRouteProvider></MemoryRouter>);
    await screen.findByText("Matching answer");
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({block:"center",behavior:"auto"}));
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement?.textContent).toContain("Matching answer");
  });
  it("opens the Notes permalink and exposes attachments beside the note composer", async () => {
    render(<MemoryRouter initialEntries={["/?article=article&articleTab=notes"]}><AppRouteProvider><ArticleNotesPanel articleId="article" article={article} /></AppRouteProvider></MemoryRouter>);
    expect(screen.getByPlaceholderText("Add a note…")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", {name:"Attach files to article"}));
    await screen.findByRole("button", {name:"Attach file"});
  });
});
