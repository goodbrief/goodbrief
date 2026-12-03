import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import FeedSidebar from "./FeedSidebar";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({signOut: vi.fn()}) }));
vi.mock("@/lib/firebase-auth", () => ({ getCurrentUser: () => null, getIdToken: async () => null }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: () => null }));
vi.mock("@/lib/http", () => ({ http: { get: vi.fn(async () => []), post: vi.fn(async () => ({})) } }));
vi.mock("@/lib/preferencesApi", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/preferencesApi")>(),
  fetchUserPreferences: async () => ({}), saveUserPreferences: vi.fn(),
}));
afterEach(cleanup);
describe("sidebar search submission", () => {
  it("submits on Enter, but not while composing text or merely editing", async () => {
    const submit = vi.fn(), change = vi.fn(), noop = () => {};
    render(<MemoryRouter><AppRouteProvider><FeedSidebar feeds={[]} tags={[]} articles={[]} stories={[]}
      viewMode="all" selectedFeedId={null} selectedStoryId={null} selectedCategory={null} selectedNoteFolder={null}
      onSetViewMode={noop} onSelectFeed={noop} onSelectStory={noop} onSelectCategory={noop} onSelectNoteFolder={noop}
      onFeedsChanged={noop} onArticlesChanged={noop} onStoriesChanged={noop}
      searchQuery="p" onSearchQueryChange={change} onSearchSubmit={submit} searching={false} navigationOrder={[]} />
    </AppRouteProvider></MemoryRouter>);
    const input = screen.getByPlaceholderText("Search…");
    expect(input.getAttribute("enterkeyhint")).toBe("search");
    fireEvent.change(input, {target:{value:"po"}}); expect(change).toHaveBeenCalledWith("po");
    fireEvent.keyDown(input, {key:"Enter", isComposing:true}); expect(submit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, {key:"Enter"}); expect(submit).toHaveBeenCalledOnce();
    await act(async () => {}); // Flush the sidebar preference load.
  });
});
