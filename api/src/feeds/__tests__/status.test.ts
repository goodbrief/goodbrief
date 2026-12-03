import { describe, it, expect, vi, beforeEach } from "vitest";

const markFeedSyncSuccess = vi.fn();
const markFeedSyncFailure = vi.fn();
vi.mock("../../lib/feedStatus.js", () => ({ markFeedSyncSuccess, markFeedSyncFailure }));

const { recordSyncOutcome } = await import("../status.js");

describe("recordSyncOutcome — skip-vs-success stamping invariant", () => {
  beforeEach(() => {
    markFeedSyncSuccess.mockClear();
    markFeedSyncFailure.mockClear();
  });

  it("success stamps success", async () => {
    await recordSyncOutcome("f1", { status: "success", fetched: 5, inserted: 2 });
    expect(markFeedSyncSuccess).toHaveBeenCalledWith("f1");
    expect(markFeedSyncFailure).not.toHaveBeenCalled();
  });

  it("error stamps failure with the message", async () => {
    await recordSyncOutcome("f1", { status: "error", message: "HTTP 502 — upstream" });
    expect(markFeedSyncFailure).toHaveBeenCalledWith("f1", "HTTP 502 — upstream");
    expect(markFeedSyncSuccess).not.toHaveBeenCalled();
  });

  it("skipped stamps NOTHING — the starvation-loop guard", async () => {
    await recordSyncOutcome("f1", { status: "skipped", reason: "min_hours_between_syncs" });
    expect(markFeedSyncSuccess).not.toHaveBeenCalled();
    expect(markFeedSyncFailure).not.toHaveBeenCalled();
  });
});
