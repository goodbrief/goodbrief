import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import type { Article } from "@/types/rss";
import Index from "./Index";

const mocks = vi.hoisted(() => ({
  auth: { user: { id: "owner", emailVerified: true }, loading: false, signOut: vi.fn(), refreshUser: vi.fn() },
  feeds: vi.fn(), list: vi.fn(), get: vi.fn(), update: vi.fn(), top: vi.fn(), search: vi.fn(), topEnabled: false,
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/useAppAppearance", () => ({ useAppAppearance: () => {} }));
vi.mock("@/hooks/useNavigationPreferences", () => ({ useNavigationPreferences: () => ({ navOrder: [], navHidden: [], saveNavigation: vi.fn() }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: async () => "test-token" }));
vi.mock("@/lib/http", () => ({ http: { get: (...args: unknown[]) => mocks.get(...args) } }));
vi.mock("@/lib/api", () => ({
  fetchArticles: (...args: unknown[]) => mocks.list(...args), fetchFeeds: () => mocks.feeds(), fetchTags: async () => [],
  updateArticle: (...args: unknown[]) => mocks.update(...args), fetchTopStories: (...args: unknown[]) => mocks.top(...args),
  syncAllFeeds: vi.fn(), syncSingleFeed: vi.fn(), searchArticles: (...args: unknown[]) => mocks.search(...args), triggerTopStoriesCluster: vi.fn(),
}));
vi.mock("@/lib/storiesApi", () => ({ fetchStories: async () => [] }));
vi.mock("@/pages/Auth", () => ({ default: () => null }));
vi.mock("@/components/AccountSecurityGate", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/PendingApproval", () => ({ default: () => null }));
vi.mock("@/components/EmailVerification", () => ({ default: () => null }));
vi.mock("@/components/ByokOnboarding", () => ({ default: () => null }));
vi.mock("@/components/stories/AllStories", () => ({ default: () => null }));
vi.mock("@/components/stories/StoryTimeline", () => ({ default: () => null }));
vi.mock("@/components/WhatsNew", () => ({ default: (p: React.ComponentProps<typeof import("@/components/WhatsNew").default>) => <button onClick={() => p.onOpenArticle("old")}>Open recap reference</button> }));
vi.mock("@/components/SearchResultsView", () => ({ default: () => null }));
vi.mock("@/components/FeedSidebar", () => ({ default: (p: React.ComponentProps<typeof import("@/components/FeedSidebar").default>) => <>
  {p.feeds.map(feed => <button key={feed.id} onClick={() => p.onSelectFeed(feed.id)}>{feed.title}</button>)}
  <button onClick={() => p.onSelectFeed("other-feed")}>Other feed</button>
  <button onClick={() => p.onSetViewMode("all")}>All articles</button>
  <input aria-label="Search library" value={p.searchQuery} onChange={e => p.onSearchQueryChange(e.target.value)} />
  <button onClick={p.onSearchSubmit}>Submit search</button>
</> }));
vi.mock("@/components/ArticleList", () => ({ default: (p: React.ComponentProps<typeof import("@/components/ArticleList").default>) => <>
  <output data-testid="feed-ids">{JSON.stringify(p.articles.map((a: Article) => a.id))}</output>
  <button onClick={() => p.onSelectArticle(p.articles[0].id)}>Open first</button>
  <button onClick={p.onLoadMore}>Load more</button>
  <button onClick={p.onArticlesChanged}>Reload list</button>
</> }));
vi.mock("@/components/ArticleView", () => ({ default: (p: React.ComponentProps<typeof import("@/components/ArticleView").default>) => <>
  <output data-testid="reader">{JSON.stringify(p.article)}</output>
  <button onClick={p.onBack}>Reader back</button>
  <button onClick={p.onToggleStar}>Star article</button>
  <button onClick={p.onTagsChanged}>Change tags</button>
  <button onClick={() => p.onArticleUpdated(p.article.id, { title: "Edited title" })}>Edit article</button>
</> }));
vi.mock("@/components/TopStoriesView", () => ({ default: (p: React.ComponentProps<typeof import("@/components/TopStoriesView").default>) => <button onClick={() => p.onSelectArticle(p.clusters[0].articles[0])}>Open ranked article</button> }));

function article(id: string, light = false): Article {
  return { id, feedId: "feed", feedTitle: "Feed", title: id, excerpt: "", content: light ? "" : "Full article",
    url: "https://example.com/" + id, publishedAt: "2026-11-06T10:00:00Z", isRead: true, isStarred: false,
    tags: [], contentLoaded: !light };
}
const page = Array.from({ length: 50 }, (_, i) => article(`recent-${i}`, true));
function raw(id = "old") {
  return { id, feed_id: "feed", title: id, content: "Full article", tag_ids: [], is_read: true,
    is_starred: false, published_at: "2026-11-01T10:00:00Z", url: "https://example.com/" + id };
}
function History() {
  const navigate = useNavigate();
  const { search } = useLocation();
  return <><output aria-label="Route">{search}</output><button onClick={() => navigate(-1)}>Browser back</button><button onClick={() => navigate(1)}>Browser forward</button></>;
}
function open(url = "/?article=old") {
  return render(<MemoryRouter initialEntries={["/", url]} initialIndex={1}><AppRouteProvider><History /><Index /></AppRouteProvider></MemoryRouter>);
}
const ids = () => JSON.parse(screen.getByTestId("feed-ids").textContent!);
const reader = () => JSON.parse(screen.getByTestId("reader").textContent!);
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear();
  mocks.auth.user = { id: "owner", emailVerified: true }; mocks.topEnabled = false;
  localStorage.setItem("gb_approved_owner", "1");
  mocks.feeds.mockResolvedValue([{ id: "feed", title: "Example feed", feedType: "newsletter" }]);
  mocks.list.mockResolvedValue(page); mocks.update.mockResolvedValue(undefined);
  mocks.top.mockResolvedValue([{ articles: [article("ranked", true)] }]);
  mocks.search.mockResolvedValue([]);
  mocks.get.mockImplementation(async (url: string) => {
    if (url === "/api/auth/profile") return { preferences: { top_stories_enabled: mocks.topEnabled } };
    if (url.endsWith("/tags")) return ["tag-one"];
    if (url.startsWith("/api/articles/")) return raw(url.split("/").pop());
    return {};
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ approved: true }) }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Reader data is separate from ordered feed pages", () => {
  it.each(["homegate", "classifieds"])("opens inline listings directly when selecting a %s newsletter", async feedSubtype => {
    mocks.feeds.mockResolvedValue([{ id: "offers", title: "Workshop offers", feedType: "newsletter", feedSubtype }]);
    mocks.get.mockImplementation(async url => url === "/api/adapter-records/listings/feed/offers"
      ? { label: "Offers", filters: [], appliedFilters: {}, sortFields: [], total: 1, rawTotal: 1, pages: 1, page: 1,
          cards: [{ title: "Example listing", badges: [] }] }
      : {});
    open("/?view=story");
    fireEvent.click(await screen.findByRole("button", { name: "Workshop offers" }));
    expect(await screen.findByRole("heading", { name: "Example listing" })).toBeVisible();
    const route = new URLSearchParams(screen.getByLabelText("Route").textContent!);
    expect(route.get("feed")).toBe("offers");
    expect(route.get("listings")).toBe("1");
  });
  it("opens a saved Listings route inline and returns to the feed's articles through Emails", async () => {
    const path = "/api/adapter-records/listings";
    mocks.list.mockResolvedValue([article("Sample email")]);
    mocks.get.mockImplementation(async url => {
      if (url === path) return { bindings: [{ feedId: "feed", bindingId: "binding" }] };
      if (url === path + "/feed/feed") return {
        label: "Stock", icon: "list", filters: [], appliedFilters: {}, sortFields: [], total: 1, rawTotal: 3,
        pages: 1, page: 1, cards: [{ title: "Sample listing", badges: [] }],
      };
      return {};
    });
    const { container } = open("/?feed=feed&listings=1");
    const main = within(await screen.findByRole("main"));
    expect(await main.findByRole("heading", { name: "Sample listing" })).toBeVisible();
    expect(main.getByRole("heading", { name: "Example feed" })).toHaveFocus();
    expect(container.querySelector('[role="dialog"],[aria-modal="true"]')).toBeNull();
    expect(main.getByRole("tab", { name: "Listings (3)" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("feed-ids")).toBeNull();
    fireEvent.mouseDown(main.getByRole("tab", { name: "Emails (1)" }), { button: 0 });
    expect(await main.findByTestId("feed-ids")).toHaveTextContent("Sample email");
    expect(main.getByRole("tab", { name: "Emails (1)" })).toHaveAttribute("aria-selected", "true");
  });
  it("executes a short search permalink and supports explicit submission after editing", async () => {
    open("/?q=x");
    await waitFor(() => expect(mocks.search).toHaveBeenCalledWith("x", expect.anything()));
    fireEvent.change(screen.getByLabelText("Search library"), { target: { value: "z" } });
    await waitFor(() => expect(screen.getByLabelText("Search library")).toHaveProperty("value", "z"));
    const calls = mocks.search.mock.calls.length;
    fireEvent.click(screen.getByText("Submit search"));
    await waitFor(() => expect(mocks.search).toHaveBeenCalledWith("z", expect.anything()));
    expect(mocks.search.mock.calls.length).toBe(calls + 1);
  });
  it("opens an old permalink, hydrates it across a list refresh, then returns without pinning it", async () => {
    open(); await waitFor(() => expect(reader().content).toBe("Full article"));
    expect(ids()).toEqual(page.map(a => a.id));
    fireEvent.click(screen.getByText("Reload list"));
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(reader().id).toBe("old"); expect(ids()).not.toContain("old");
    fireEvent.click(screen.getByText("Reader back"));
    await waitFor(() => expect(screen.queryByTestId("reader")).toBeNull());
    expect(ids()).toEqual(page.map(a => a.id));
    mocks.list.mockResolvedValueOnce([article("next-page", true)]);
    fireEvent.click(screen.getByText("Load more"));
    await waitFor(() => expect(ids()).toHaveLength(51));
    expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 50 }));
  });
  it("restores browser Back/Forward without changing feed membership or order", async () => {
    open(); await waitFor(() => expect(reader().id).toBe("old"));
    fireEvent.click(screen.getByText("Browser back"));
    await waitFor(() => expect(screen.queryByTestId("reader")).toBeNull());
    expect(ids()).toEqual(page.map(a => a.id));
    fireEvent.click(screen.getByText("Browser forward"));
    await waitFor(() => expect(reader().id).toBe("old"));
    expect(ids()).toEqual(page.map(a => a.id));
  });
  it("ignores a detail response arriving after Back and a feed switch", async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise(r => { resolve = r; });
    mocks.get.mockImplementation((url: string) => url.startsWith("/api/articles/") ? pending : Promise.resolve({}));
    open(); await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/api/articles/old"));
    fireEvent.click(screen.getByText("Browser back"));
    fireEvent.click(screen.getAllByText("Other feed")[0]);
    await waitFor(() => expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ feedId: "other-feed" })));
    await act(async () => { resolve(raw()); await pending; });
    expect(screen.queryByTestId("reader")).toBeNull(); expect(ids()).not.toContain("old");
  });
  it("keeps star, tag and edit actions working for an article outside the feed", async () => {
    open(); await waitFor(() => expect(reader().id).toBe("old"));
    fireEvent.click(screen.getByText("Star article"));
    await waitFor(() => expect(reader().isStarred).toBe(true));
    expect(mocks.update).toHaveBeenCalledWith("old", { is_starred: true });
    fireEvent.click(screen.getByText("Change tags"));
    await waitFor(() => expect(reader().tags).toEqual(["tag-one"]));
    fireEvent.click(screen.getByText("Edit article")); expect(reader().title).toBe("Edited title");
    expect(ids()).not.toContain("old");
  });
  it("opens a ranked article without injecting it into chronological pagination", async () => {
    mocks.topEnabled = true; localStorage.setItem("gb-top-mode", "1");
    open("/"); await waitFor(() => expect(mocks.top).toHaveBeenCalled());
    fireEvent.click(screen.getByText("Open ranked article"));
    await waitFor(() => expect(reader().content).toBe("Full article"));
    fireEvent.click(screen.getByText("Reader back"));
    await waitFor(() => expect(screen.queryByTestId("reader")).toBeNull());
    fireEvent.click(screen.getByTitle("Back to chronological"));
    expect(ids()).toEqual(page.map(a => a.id));
  });
  it("hydrates an existing light row without duplicating or reordering it", async () => {
    open("/"); await waitFor(() => expect(ids()).toHaveLength(50));
    fireEvent.click(screen.getByText("Open first"));
    await waitFor(() => expect(reader().content).toBe("Full article"));
    expect(reader().id).toBe("recent-0"); expect(ids()).toEqual(page.map(a => a.id));
    fireEvent.click(screen.getByText("Reader back"));
    await waitFor(() => expect(screen.queryByTestId("reader")).toBeNull());
    expect(ids()).toHaveLength(50);
  });
  it("keeps the reader open when the initial feed page arrives after its detail", async () => {
    let resolve!: (value: Article[]) => void;
    const pending = new Promise<Article[]>(r => { resolve = r; });
    mocks.list.mockReturnValueOnce(pending);
    open(); await waitFor(() => expect(reader().id).toBe("old"));
    expect(ids()).toEqual([]);
    await act(async () => { resolve(page); await pending; });
    expect(reader().id).toBe("old"); expect(ids()).toEqual(page.map(a => a.id));
    fireEvent.click(screen.getByText("Reader back"));
    await waitFor(() => expect(screen.queryByTestId("reader")).toBeNull());
    expect(ids()).not.toContain("old");
  });
  it("does not add a missing or unauthorized permalink to the feed", async () => {
    mocks.get.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/articles/")) throw new Error("not found");
      return {};
    });
    open(); await screen.findByText(/This article could not be opened/);
    expect(screen.queryByTestId("reader")).toBeNull();
    expect(ids()).toEqual(page.map(a => a.id));
    fireEvent.click(screen.getByText("Back to list"));
    await waitFor(() => expect(screen.queryByText(/This article could not be opened/)).toBeNull());
  });
  it("routes recap references through the same cancellable reader instead of a second fetch/injection path", async () => {
    let resolve!: (value: unknown) => void;
    const pending = new Promise(r => { resolve = r; });
    mocks.get.mockImplementation((url: string) => url.startsWith("/api/articles/") ? pending : Promise.resolve({}));
    open("/?view=whatsnew");
    await screen.findByText("Open recap reference");
    fireEvent.click(screen.getByText("Open recap reference"));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/api/articles/old"));
    fireEvent.click(screen.getByText("Browser back"));
    fireEvent.click(screen.getAllByText("All articles")[0]);
    await waitFor(() => expect(ids()).toHaveLength(50));
    await act(async () => { resolve(raw()); await pending; });
    expect(screen.queryByTestId("reader")).toBeNull(); expect(ids()).not.toContain("old");
    expect(mocks.get.mock.calls.filter(([url]) => url === "/api/articles/old")).toHaveLength(1);
  });
});
