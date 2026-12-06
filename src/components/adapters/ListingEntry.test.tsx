import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

it("links to the selected bound feed and skips discovery on the listings route", async () => {
  const get = vi.spyOn(http, "get").mockResolvedValue({ bindings: [{ feedId: "feed-a", bindingId: "binding-a" }] });
  const view = render(entry("feed-b"));
  await act(async () => {});
  expect(screen.queryByRole("link")).toBeNull();
  view.rerender(entry("feed-a"));
  const open = await screen.findByRole("link", { name: "Dashboard / Listings" });
  expect(open).toHaveAttribute("href", "/?feed=feed-a&listings=1");
  await act(async () => fireEvent.click(open));
  expect(view.container).toBeEmptyDOMElement();
  expect(get).toHaveBeenCalledTimes(1);

  view.unmount();
  get.mockClear();
  render(entry("feed-a", "/?feed=feed-a&listings=1"));
  expect(get).not.toHaveBeenCalled();
});
