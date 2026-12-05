import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ListingEntry } from "./ListingEntry";
import { ApiError, http } from "@/lib/http";

vi.mock("@/lib/firebase-auth", () => ({ getIdToken: async () => null }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const path = "/api/adapter-records/listings";
const entry = (feedId?: string) => <StrictMode><ListingEntry feedId={feedId} /></StrictMode>;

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
    .mockResolvedValue({ listing: { version: 1, label: "Workshop", card: { title: "title", subtitle: "caption" } },
      records: [{ title: "<em>Lamp</em>", caption: "https://example.com/track" }] });
  const view = render(entry("feed-b"));
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "Listings" })).toBeNull();
  view.rerender(entry("feed-a"));
  const open = await screen.findByRole("button", { name: "Listings" });
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(open);
  expect(await screen.findByRole("heading", { name: "<em>Lamp</em>" })).toBeVisible();
  expect(screen.getByRole("dialog").querySelector("em")).toBeNull();
  expect(screen.queryByText(/https:/)).toBeNull();
  expect(get).toHaveBeenLastCalledWith(path + "/binding-a", expect.objectContaining({ retry: false }));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(open).toBeVisible();
});
