import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import FeedSidebar from "@/components/FeedSidebar";
import { DEFAULT_ORDER } from "@/components/NavCustomizer";
import { defaultTickers, legacyRecaps, newsletterFor } from "./registry";

vi.mock("./registered", () => ({ adapters: [] }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ signOut: vi.fn() }) }));
vi.mock("@/lib/firebase-auth", () => ({ getCurrentUser: () => null, getIdToken: async () => null }));
vi.mock("@/lib/http", () => ({ http: { get: async () => [], post: async () => ({}) } }));
vi.mock("@/lib/preferencesApi", async original => ({
  ...await original<typeof import("@/lib/preferencesApi")>(),
  fetchUserPreferences: async () => ({}), saveUserPreferences: vi.fn(),
}));
afterEach(cleanup);

it("renders an unknown subtype as a normal newsletter and ignores stale sidebar keys", async () => {
  const noop = () => {};
  const feed = { id: "one", title: "Example bulletin", url: "https://example.com/feed",
    category: "", icon: "", feedType: "newsletter" as const, feedSubtype: "retired", articleCount: 0 };
  render(<MemoryRouter><AppRouteProvider><FeedSidebar feeds={[feed]} tags={[]} articles={[]} stories={[]}
    viewMode="all" selectedFeedId={null} selectedStoryId={null} selectedCategory={null} selectedNoteFolder={null}
    onSetViewMode={noop} onSelectFeed={noop} onSelectStory={noop} onSelectCategory={noop} onSelectNoteFolder={noop}
    onFeedsChanged={noop} onArticlesChanged={noop} onStoriesChanged={noop}
    searchQuery="" onSearchQueryChange={noop} searching={false} navigationOrder={["retired", "newsletters"]} />
  </AppRouteProvider></MemoryRouter>);
  await act(async () => {});
  expect(screen.getByText("Example bulletin")).toBeTruthy();
  expect(screen.queryByText("retired")).toBeNull();
  expect(DEFAULT_ORDER).toContain("newsletters");
  expect(newsletterFor(feed.feedSubtype)).toBeUndefined();
  expect(defaultTickers).toEqual([]);
  expect(legacyRecaps).toEqual([]);
});
