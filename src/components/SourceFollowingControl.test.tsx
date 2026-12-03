import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SourceFollowingControl from "./SourceFollowingControl";
import type { Feed } from "@/types/rss";

const { patch, toast } = vi.hoisted(() => ({ patch: vi.fn(), toast: vi.fn() }));
vi.mock("@/lib/api", () => ({ patchExtractionConfig: patch }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const feed: Feed = { id: "f", title: "Example", url: "https://example.test", category: "", icon: "", feedType: "podcast" };
beforeEach(() => { vi.clearAllMocks(); patch.mockResolvedValue(undefined); });

describe("source following control", () => {
  it("stops without changing visibility, recap or episode automation settings", async () => {
    const changed = vi.fn();
    render(<SourceFollowingControl feed={feed} onFeedsChanged={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop following Example" }));
    await waitFor(() => expect(changed).toHaveBeenCalledOnce());
    expect(patch).toHaveBeenCalledWith("f", { paused: true });
  });
  it("resumes a stopped source", async () => {
    render(<SourceFollowingControl feed={{ ...feed, extractionConfig: { paused: true } }} onFeedsChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume following Example" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith("f", { paused: false }));
  });
  it("reports failure without claiming success", async () => {
    patch.mockRejectedValue(new Error("Offline"));
    const changed = vi.fn();
    render(<SourceFollowingControl feed={feed} onFeedsChanged={changed} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop following Example" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
    expect(changed).not.toHaveBeenCalled();
  });
  it("explains email delivery and publisher subscription semantics", () => {
    render(<SourceFollowingControl feed={{ ...feed, feedType: "newsletter" }} onFeedsChanged={vi.fn()} />);
    expect(screen.getByText(/does not unsubscribe at the publisher/)).toBeTruthy();
  });
  it("does not add following controls to manual uploads", () => {
    render(<SourceFollowingControl feed={{ ...feed, extractionConfig: { manual: true, paused: true } }} onFeedsChanged={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
