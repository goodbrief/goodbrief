import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";

const state = vi.hoisted(() => ({
  auth: { user: { id: "alice", emailVerified: true }, loading: false, signOut: vi.fn(), refreshUser: vi.fn() },
  get: vi.fn(), articles: vi.fn(), feeds: vi.fn(), tags: vi.fn(), stories: vi.fn(), passkey: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => state.auth }));
vi.mock("@/hooks/useAppAppearance", () => ({ useAppAppearance: vi.fn() }));
vi.mock("firebase/auth", () => ({ onIdTokenChanged: (_auth: unknown, callback: () => void) => { callback(); return () => {}; } }));
vi.mock("@/lib/firebase-auth", () => ({ auth: {}, getIdToken: async () => "test-token" }));
vi.mock("@/lib/passkeys", () => ({ passkeysSupported: () => true, signInWithPasskey: state.passkey }));
vi.mock("@/lib/http", () => ({ http: { get: state.get }, ApiError: class extends Error {} }));
vi.mock("@/lib/api", () => ({ fetchArticles: state.articles, fetchFeeds: state.feeds, fetchTags: state.tags,
  syncAllFeeds: vi.fn(), syncSingleFeed: vi.fn(), updateArticle: vi.fn(), searchArticles: vi.fn(),
  fetchTopStories: vi.fn(), triggerTopStoriesCluster: vi.fn() }));
vi.mock("@/lib/storiesApi", () => ({ fetchStories: state.stories }));
vi.mock("@/components/NavCustomizer", () => ({ DEFAULT_ORDER: [] }));
vi.mock("@/pages/Auth", () => ({ default: () => null }));
vi.mock("@/components/PendingApproval", () => ({ default: () => <div>Pending approval</div> }));
vi.mock("@/components/EmailVerification", () => ({ default: () => null }));
vi.mock("@/components/FeedSidebar", () => ({ default: () => <div>Private navigation</div> }));
vi.mock("@/components/ArticleList", () => ({ default: ({ articles }: { articles: { id: string; title: string }[] }) =>
  <div>{articles.map((article) => <p key={article.id}>{article.title}</p>)}</div> }));
vi.mock("@/components/ArticleView", () => ({ default: () => null }));
vi.mock("@/components/stories/StoryTimeline", () => ({ default: () => null }));
vi.mock("@/components/WhatsNew", () => ({ default: () => null }));
vi.mock("@/components/SearchResultsView", () => ({ default: () => null }));
vi.mock("@/components/ByokOnboarding", () => ({ default: () => null }));
vi.mock("@/components/TopStoriesView", () => ({ default: () => null }));
vi.mock("@/components/stories/AllStories", () => ({ default: () => null }));
import Index from "./Index";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => { resolve = accept; });
  return { promise, resolve };
}
const app = () => <MemoryRouter><AppRouteProvider><Index /></AppRouteProvider></MemoryRouter>;
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear(); sessionStorage.clear();
  state.auth.user = { id: "alice", emailVerified: true };
  state.articles.mockResolvedValue([{ id: "alice-article", title: "Alice private article" }]);
  state.feeds.mockResolvedValue([]); state.tags.mockResolvedValue([]); state.stories.mockResolvedValue([]);
  vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, json: async () => ({ approved: true }) } as Response);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("MFA startup scheduling", () => {
  it("loads articles and navigation in parallel with verification without rendering them early", async () => {
    const security = deferred<{ verification_required: boolean }>();
    state.get.mockImplementation((path: string) => path.endsWith("/session") ? security.promise : Promise.resolve({}));
    render(app());
    await waitFor(() => expect(state.articles).toHaveBeenCalled());
    expect(state.feeds).toHaveBeenCalled(); expect(state.tags).toHaveBeenCalled(); expect(state.stories).toHaveBeenCalled();
    expect(screen.getByRole("status", { name: "Loading GoodBrief" })).toBeInTheDocument();
    expect(screen.queryByText("Alice private article")).not.toBeInTheDocument();
    expect(screen.queryByText("Private navigation")).not.toBeInTheDocument();
    await act(async () => { security.resolve({ verification_required: false }); });
    expect(await screen.findByText("Alice private article")).toBeInTheDocument();
    expect(state.articles).toHaveBeenCalledTimes(1);
    expect(state.feeds).toHaveBeenCalledTimes(1);
    expect(state.tags).toHaveBeenCalledTimes(1);
    expect(state.stories).toHaveBeenCalledTimes(1);
  });
  it("still blocks a password-only session even with cached approval and finished reads", async () => {
    localStorage.setItem("gb_approved_alice", "1");
    state.get.mockImplementation((path: string) => Promise.resolve(path.endsWith("/session") ? { verification_required: true } : {}));
    render(app());
    expect(await screen.findByText("Verify it’s you")).toBeInTheDocument();
    expect(state.articles).toHaveBeenCalled();
    expect(screen.queryByText("Alice private article")).not.toBeInTheDocument();
    expect(screen.queryByText("Private navigation")).not.toBeInTheDocument();
  });
  it("does not reuse a previous account's verification or late preloaded data", async () => {
    const alice = deferred<{ id: string; title: string }[]>();
    const bobSecurity = deferred<{ verification_required: boolean }>();
    state.articles.mockReturnValueOnce(alice.promise).mockResolvedValue([{ id: "bob-article", title: "Bob private article" }]);
    state.get.mockImplementation((path: string) => Promise.resolve(path.endsWith("/session") ? { verification_required: false } : {}));
    const view = render(app());
    expect(await screen.findByText("Private navigation")).toBeInTheDocument();
    state.auth.user = { id: "bob", emailVerified: true };
    state.get.mockImplementation((path: string) => path.endsWith("/session") ? bobSecurity.promise : Promise.resolve({}));
    view.rerender(app());
    expect(screen.queryByText("Private navigation")).not.toBeInTheDocument();
    await act(async () => { alice.resolve([{ id: "alice-article", title: "Alice private article" }]); });
    expect(screen.queryByText("Alice private article")).not.toBeInTheDocument();
    await act(async () => { bobSecurity.resolve({ verification_required: false }); });
    expect(await screen.findByText("Bob private article")).toBeInTheDocument();
    expect(screen.queryByText("Alice private article")).not.toBeInTheDocument();
  });
  it("retries rejected reads after same-account passkey verification without a user-change event", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let required = true;
    state.get.mockImplementation((path: string) => Promise.resolve(path.endsWith("/session") ? { verification_required: required } : {}));
    state.articles.mockRejectedValueOnce(new Error("MFA required"));
    state.passkey.mockImplementation(async () => { required = false; });
    render(app());
    fireEvent.click(await screen.findByRole("button", { name: "Verify with a passkey" }));
    expect(await screen.findByText("Alice private article")).toBeInTheDocument();
    expect(state.articles).toHaveBeenCalledTimes(2);
    expect(state.auth.user.id).toBe("alice");
  });
});
