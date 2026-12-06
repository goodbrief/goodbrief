import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import FeedSidebar from "./FeedSidebar";
import { DEFAULT_ORDER } from "./NavCustomizer";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({signOut: vi.fn()}) }));
vi.mock("@/lib/firebase-auth", () => ({ getCurrentUser: () => null, getIdToken: async () => null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => null }));
vi.mock("@/lib/http", () => ({ http: { get: vi.fn(async () => []), post: vi.fn(async () => ({})) } }));
vi.mock("@/lib/preferencesApi", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/preferencesApi")>(),
  fetchUserPreferences: async () => ({}), saveUserPreferences: vi.fn(),
}));
vi.mock("@/adapters/registry", async importOriginal => ({
  ...await importOriginal<typeof import("@/adapters/registry")>(),
  newsletters: [{ subtype: "sample", nav: { key: "sample-listings", label: "Sample listings", emoji: "📋" }, Icon: () => null }],
}));
afterEach(cleanup);

function sidebar(props: Partial<React.ComponentProps<typeof FeedSidebar>>) {
  const noop = () => {};
  return <FeedSidebar feeds={[]} tags={[]} articles={[]} stories={[]}
    viewMode="all" selectedFeedId={null} selectedStoryId={null} selectedCategory={null} selectedNoteFolder={null}
    onSetViewMode={noop} onSelectFeed={noop} onSelectStory={noop} onSelectCategory={noop} onSelectNoteFolder={noop}
    onFeedsChanged={noop} onArticlesChanged={noop} onStoriesChanged={noop}
    searchQuery="" onSearchQueryChange={noop} searching={false} navigationOrder={[]} {...props} />;
}

describe("sidebar search submission", () => {
  it("submits on Enter, but not while composing text or merely editing", async () => {
    const submit = vi.fn(), change = vi.fn();
    render(<MemoryRouter><AppRouteProvider>
      {sidebar({ searchQuery: "p", onSearchQueryChange: change, onSearchSubmit: submit })}
    </AppRouteProvider></MemoryRouter>);
    const input = screen.getByPlaceholderText("Search…");
    expect(input.getAttribute("enterkeyhint")).toBe("search");
    fireEvent.change(input, {target:{value:"po"}}); expect(change).toHaveBeenCalledWith("po");
    fireEvent.keyDown(input, {key:"Enter", isComposing:true}); expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, {key:"Enter"}); expect(submit).toHaveBeenCalledOnce();
    await act(async () => {}); // Flush the sidebar preference load.
  });
});

function Destination() {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  return <output aria-label="Destination">{JSON.stringify(["panel", "sub", "kind", "feed"].map(key => params.get(key)).concat(hash))}</output>;
}

it.each([
  ["Manage Stories", "sources", "monitoring", null, ""],
  ["Manage Feeds", "sources", "manage", "feeds", ""],
  ["Manage Newsletters", "sources", "manage", "newsletters", ""],
  ["Manage newsletters and sample listings", "sources", "manage", "newsletters", ""],
  ["Manage Bookmark Sources", "sources", "manage", "bookmarks", ""],
  ["Manage YouTube Channels", "sources", "manage", "youtube", ""],
  ["Manage Podcasts", "sources", "manage", "podcasts", ""],
  ["Manage publications", "sources", "manage", "publications", ""],
  ["Manage Agent News", "sources", "manage", "agent-news", ""],
  ["Manage X Accounts", "sources", "manage", "x", ""],
  ["Manage Crawlers", "sources", "manage", "crawlers", ""],
  ["Manage prediction trackers", "sources", "manage", "predictions", ""],
  ["Manage Notes", "sources", "manage", "notes", ""],
  [/Weather.*Set location/, "recaps", "sections", null, "#weather"],
  ["Edit watchlist", "recaps", "sections", null, "#watchlist"],
  ["Settings", "settings", null, null, ""],
])("opens the canonical in-page destination from %s", async (name, panel, sub, kind, hash) => {
  const close = vi.fn();
  render(<MemoryRouter initialEntries={["/?panel=reading&sub=appearance&feed=sample-source#old"]}><AppRouteProvider>
    {sidebar({ navigationOrder: DEFAULT_ORDER, onClose: close })}
    <Destination />
  </AppRouteProvider></MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name }));
  await waitFor(() => expect(screen.getByLabelText("Destination").textContent).toBe(JSON.stringify([panel, sub, kind, "sample-source", hash])));
  expect(close).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});
