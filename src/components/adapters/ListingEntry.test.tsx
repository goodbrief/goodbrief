import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ListingEntry } from "./ListingEntry";
import { ApiError, http } from "@/lib/http";

vi.mock("@/lib/firebase-auth", () => ({ getIdToken: async () => null }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const path = "/api/adapter-records/listings";
const entry = (feedId?: string, url = "/") => <StrictMode><MemoryRouter initialEntries={[url]}>
  <AppRouteProvider><ListingEntry feedId={feedId} /></AppRouteProvider>
</MemoryRouter></StrictMode>;

it.each(["empty", "network error", "404"] as const)("keeps navigation empty after %s, including on return to the feed", async outcome => {
  const get = vi.spyOn(http, "get");
  if (outcome === "empty") get.mockResolvedValue({ bindings: [] });
  else get.mockRejectedValue(outcome === "404" ? new ApiError("Missing", 404) : new Error("Offline"));
  const view = render(entry());
  expect(get).not.toHaveBeenCalled();
  await act(async () => view.rerender(entry("feed-a")));
  expect(view.container).toBeEmptyDOMElement();
  await act(async () => view.rerender(entry()));
  await act(async () => view.rerender(entry("feed-b")));
  expect(view.container).toBeEmptyDOMElement();
  expect(get).toHaveBeenCalledExactlyOnceWith(path, expect.objectContaining({ retry: false }));
});

it("opens only the selected feed’s listing on demand and returns to the feed", async () => {
  const get = vi.spyOn(http, "get").mockResolvedValueOnce({ bindings: [{ feedId: "feed-a", bindingId: "binding-a" }] })
    .mockResolvedValue({label:"Workshop",icon:"list",filters:[],appliedFilters:{},total:1,pages:1,page:1,sortFields:[],
      cards:[{title:"<em>Lamp</em>",badges:[]}]});
  const view = render(entry("feed-b"));
  await act(async () => {});
  expect(screen.queryByRole("link", { name: "Listings" })).toBeNull();
  view.rerender(entry("feed-a"));
  const open = await screen.findByRole("link", { name: "Listings" });
  expect(get).toHaveBeenCalledTimes(1);
  expect(open).toHaveAttribute("href", "/?feed=feed-a&listings=1");
  await act(async () => {
    fireEvent.click(open);
    await import("./ListingView");
  });
  expect(await screen.findByRole("heading", { name: "<em>Lamp</em>" })).toBeVisible();
  expect(screen.getByRole("dialog").querySelector("em")).toBeNull();
  expect(screen.queryByText(/https:/)).toBeNull();
  expect(get).toHaveBeenLastCalledWith(path + "/feed/feed-a", expect.objectContaining({ retry: false }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(open).toBeVisible();
});

it("opens a cold link without feed discovery and reports an unavailable listing", async () => {
  const get = vi.spyOn(http, "get").mockRejectedValue(new ApiError("Missing", 404));
  render(entry(undefined, "/?feed=feed-b&listings=1"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Listing unavailable.");
  expect(get.mock.calls.every(([url]) => url === path + "/feed/feed-b")).toBe(true);
});
