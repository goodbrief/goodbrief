import { Suspense } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { addNewsletterFeed } from "@/lib/api";
import type { Article } from "@/types/rss";
import { classifieds } from "./index";

vi.mock("@/lib/api", () => ({ addNewsletterFeed: vi.fn() }));
const { Add, View } = classifieds.newsletter!;

it("creates a classifieds feed and shows its receiving address", async () => {
  vi.mocked(addNewsletterFeed).mockResolvedValue({
    id: "sample", title: "Bulletin", url: "", icon: "🏷️", category: "Newsletters",
    newsletterAddress: "bulletin@example.test",
  });
  const added = vi.fn();
  render(<Suspense fallback={null}><Add onFeedAdded={added} onClose={vi.fn()} /></Suspense>);
  const [name] = await screen.findAllByRole("textbox");
  fireEvent.change(name, { target: { value: "Bulletin" } });
  fireEvent.click(screen.getByRole("button", { name: "Generate Email Address" }));
  expect(await screen.findByDisplayValue("bulletin@example.test")).toBeInTheDocument();
  expect(addNewsletterFeed).toHaveBeenCalledWith("Bulletin", "Newsletters", "listing_bulletin");
  expect(added).toHaveBeenCalledOnce();
});

it("opens the selected listing and requests the next page", () => {
  const select = vi.fn(), more = vi.fn();
  render(<View feedId="feed" articles={[{ id: "desk-7", title: "Reading desk" } as Article]}
    tags={[]} loading={false} selectedArticleId={null} onSelectArticle={select}
    onToggleStar={vi.fn()} hasMore onLoadMore={more} />);
  fireEvent.click(screen.getByRole("button", { name: "Reading desk" }));
  fireEvent.click(screen.getByRole("button", { name: "Load more listings" }));
  expect(select).toHaveBeenCalledWith("desk-7");
  expect(more).toHaveBeenCalledOnce();
});
