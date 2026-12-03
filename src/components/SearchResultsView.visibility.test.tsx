import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SearchResultsView from "./SearchResultsView";
import type { Article } from "@/types/rss";

const rows = ["rss", "newsletter", "rss"].map((feedType, i) => ({
  id: String(i), feedId: String(i), feedTitle: "Example", feedType,
  title: `Article ${i}`, url: "https://example.com", excerpt: "Text", tags: [],
  publishedAt: `2026-11-0${i + 1}T10:00:00Z`, isRead: false, isStarred: false,
} as Article));
const base = { articles: rows, feeds: [], tags: [], navOrder: [], navHidden: [],
  selectedArticleId: null, onSelectArticle: vi.fn(), onToggleStar: vi.fn() };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("viewport search evidence", () => {
  it("requests only intersecting rows, preserves the observer on evidence edits, and resets on filter/query changes", () => {
    const observers: { notify: (ids: string[]) => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];
    vi.stubGlobal("IntersectionObserver", class {
      observe = vi.fn(); disconnect = vi.fn();
      constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit) {
        expect(options.rootMargin).toBe("120px 0px");
        observers.push({ observe: this.observe, disconnect: this.disconnect,
          notify: ids => callback(this.observe.mock.calls.map(([target]) => ({target, isIntersecting: ids.includes(target.dataset.searchArticleId)})) as IntersectionObserverEntry[], this as unknown as IntersectionObserver) });
      }
    });
    const visible = vi.fn();
    const { rerender } = render(<SearchResultsView {...base} onVisibleArticleIds={visible} previewVersion={1} />);
    expect(observers[0].observe).toHaveBeenCalledTimes(3);
    expect(visible).not.toHaveBeenCalled();
    act(() => observers[0].notify(["2"])); expect(visible).toHaveBeenLastCalledWith(["2"]);
    act(() => observers[0].notify(["1"])); expect(visible).toHaveBeenLastCalledWith(["1"]);
    rerender(<SearchResultsView {...base} articles={rows.map(row => ({...row, isRead: true, searchMatches: []}))} onVisibleArticleIds={visible} previewVersion={1} />);
    expect(observers).toHaveLength(1);
    rerender(<SearchResultsView {...base} onVisibleArticleIds={visible} previewVersion={2} />);
    expect(observers[0].disconnect).toHaveBeenCalledOnce(); expect(observers).toHaveLength(2);
    act(() => observers[1].notify(["2"])); expect(visible).toHaveBeenLastCalledWith(["2"]);
    fireEvent.click(screen.getByRole("button", {name:"Newsletters"}));
    expect(observers[1].disconnect).toHaveBeenCalledOnce();
    expect(observers[2].observe.mock.calls.map(([target]) => target.dataset.searchArticleId)).toEqual(["1"]);
    cleanup(); expect(observers[2].disconnect).toHaveBeenCalledOnce();
  });
  it("retains previews on browsers without IntersectionObserver", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const visible = vi.fn(); render(<SearchResultsView {...base} onVisibleArticleIds={visible} />);
    expect(visible).toHaveBeenCalledExactlyOnceWith(["2", "1", "0"]);
  });
  it("explains a deferred single-character search without claiming an empty result", () => {
    render(<SearchResultsView {...base} articles={[]} awaitingSubmit />);
    expect(screen.getByRole("status").textContent).toContain("Press Enter");
    expect(screen.queryByText("No results found")).toBeNull();
  });
});
