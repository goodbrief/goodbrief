import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import Index from "./Index";

const user = { id: "example-owner", emailVerified: true };
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user, loading: false }) }));
vi.mock("@/lib/firebase-auth", () => ({ getIdToken: async () => "fixture", getCurrentUser: () => user }));
vi.mock("@/components/FeedSidebar", () => ({ default: () => <nav aria-label="Feeds" /> }));
vi.mock("@/components/ArticleList", () => ({ default: () => null }));
vi.mock("@/components/AccountSecurityGate", () => ({ default: ({ children }: { children: ReactNode }) => children }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const path = "/api/adapter-records/listings";
const feed = "example-feed";
const feedPath = `${path}/feed/${feed}`;
const bookmark = `/?feed=${feed}`;
const target = bookmark + "&listings=1";
function openBookmark(url: string, bindingResponse: () => Promise<Response> = async () => Response.json({
  bindings: [{ feedId: "ordinary", bindingId: "other" }, { feedId: feed, bindingId: "bound" }],
})) {
  const requests: string[] = [];
  const feeds = [feed, "ordinary", "unbound"].map(id => ({
    id, title: id, feed_type: "newsletter", feed_subtype: null,
  }));
  const responses: Record<string, unknown> = {
    "/api/feeds": feeds,
    "/api/auth/approval-status": { approved: true },
    "/api/auth/profile": { preferences: {} },
    [feedPath]: {
      label: "Fixtures", icon: "list", rawTotal: 2, hasStatistics: true,
      cards: [{ title: "Example listing", badges: [] }],
      total: 2, page: 1, pages: 2, filters: [], sortFields: [],
    },
    [feedPath + "/statistics"]: [],
  };
  vi.stubGlobal("fetch", async (url: string) => {
    const pathname = new URL(url, "https://example.com").pathname;
    requests.push(pathname);
    if (pathname === path) return bindingResponse();
    return Response.json(responses[pathname] ?? []);
  });
  const router = createMemoryRouter([{ path: "/", element: <AppRouteProvider><Index /></AppRouteProvider> }],
    { initialEntries: ["/", url], initialIndex: 1 });
  render(<RouterProvider router={router} />);
  const address = () => {
    const { pathname, search, hash } = router.state.location;
    return pathname + search + hash;
  };
  return { router, address, requests };
}

it.each([
  [bookmark, "Dashboard", target],
  [target, "Dashboard", target],
  [target + "&listingTab=dashboard", "Dashboard", target + "&listingTab=dashboard"],
  [target + "&listingTab=listings", "Listings", target + "&listingTab=listings"],
  [target + "&listingTab=emails", "Emails", target + "&listingTab=emails"],
  [bookmark + "&tab=dashboard", "Dashboard", bookmark + "&tab=dashboard&listings=1"],
  [bookmark + "&tab=listings", "Dashboard", bookmark + "&tab=listings&listings=1"],
  [bookmark + "&tab=emails", "Dashboard", bookmark + "&tab=emails&listings=1"],
])("opens %s on %s in the Listings reader", async (url, tab, expectedAddress) => {
  const { requests, address, router } = openBookmark(url);
  await waitFor(() => expect(address()).toBe(expectedAddress));
  await screen.findByRole("tab", { name: new RegExp("^" + tab), selected: true });
  expect(screen.queryByRole("dialog")).toBeNull();
  if (tab === "Listings") {
    await screen.findByRole("heading", { name: "Example listing" });
    expect(screen.getByRole("navigation", { name: "Listing pages" })).toBeInTheDocument();
  }
  expect(requests.includes(path)).toBe(!new URL(url, "https://example.com").searchParams.has("listings"));
  expect(requests).toContain(feedPath);
  expect(requests).not.toContain("/api/content/listings/search");
  expect(screen.queryByText("Classifieds")).toBeNull();
  await act(() => router.navigate(-1));
  expect(address()).toBe("/");
});

it.each(["Dashboard", "Listings"])("opens the full-height mobile menu over the %s pane", async tab => {
  vi.stubGlobal("innerWidth", 390);
  openBookmark(target + "&listingTab=" + tab.toLowerCase());
  const selectedTab = await screen.findByRole("tab", { name: new RegExp("^" + tab), selected: true });
  expect(screen.queryByRole("navigation", { name: "Feeds" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));

  const sidebar = screen.getByRole("navigation", { name: "Feeds" });
  expect(sidebar.parentElement).toHaveClass("fixed", "inset-y-0");
  expect(screen.getByRole("main")).not.toContainElement(sidebar);
  expect(selectedTab).toHaveAttribute("aria-selected", "true");
});

it.each([
  "/?feed=unbound", "/?feed=missing",
  "/?feed=example-feed&article=example-article", "/?feed=example-feed&q=needle",
  "/?feed=example-feed&view=unread",
])("preserves %s after feed and binding discovery", async url => {
  const { address, requests } = openBookmark(url);
  await waitFor(() => expect(requests).toContain("/api/feeds"));
  await act(async () => {});
  expect(address()).toBe(url);
});

it("ignores a late binding response after navigation", async () => {
  let resolve!: (response: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const { requests, router, address } = openBookmark(bookmark, () => pending);
  await vi.waitFor(() => expect(requests).toContain(path));
  await act(() => router.navigate("/?feed=ordinary"));
  await act(async () => { resolve(Response.json({ bindings: [{ feedId: feed, bindingId: "bound" }] })); });
  expect(address()).toBe("/?feed=ordinary");
});

it("leaves the original address when binding discovery fails", async () => {
  const url = bookmark + "&tab=dashboard";
  const { address, requests } = openBookmark(url, async () => new Response(null, { status: 503 }));
  await waitFor(() => expect(requests).toContain(path));
  expect(address()).toBe(url);
});
