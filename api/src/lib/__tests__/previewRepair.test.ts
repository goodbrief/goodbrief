import { describe, expect, it, vi } from "vitest";
import { applyPreviewBatch, flushPreviewSearchIndex } from "../previewRepair.js";

describe("one-off preview GIN maintenance", () => {
  it("flushes only the known search index in its own bounded transaction", async () => {
    const run = vi.fn().mockResolvedValue({ rows: [] });
    run.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ pages_flushed: "29" }] });
    expect(await flushPreviewSearchIndex(run)).toBe(29);
    expect(run.mock.calls.map(([sql]) => sql)).toEqual([
      "BEGIN", "SET LOCAL statement_timeout = '45s'",
      "SELECT gin_clean_pending_list('public.idx_articles_search_vec'::regclass) AS pages_flushed", "COMMIT",
    ]);
  });
  it("rolls back a failed maintenance operation without retrying indefinitely", async () => {
    const error = { code: "57014" };
    const run = vi.fn().mockResolvedValue({ rows: [] });
    run.mockResolvedValueOnce({ rows: [] }).mockResolvedValueOnce({ rows: [] }).mockRejectedValueOnce(error);
    await expect(flushPreviewSearchIndex(run)).rejects.toBe(error);
    expect(run.mock.calls.map(([sql]) => sql).at(-1)).toBe("ROLLBACK");
    expect(run).toHaveBeenCalledTimes(4);
  });
});

describe("bounded preview repair writes", () => {
  it("does not retry successful batches", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const deferred = vi.fn();
    await applyPreviewBatch([1, 2], write, deferred);
    expect(write.mock.calls).toEqual([[[1, 2]]]);
    expect(deferred).not.toHaveBeenCalled();
  });
  it("retries timed-out batches once as single rows and reports blocked records", async () => {
    const write = vi.fn().mockRejectedValueOnce({ code: "57014" })
      .mockRejectedValueOnce({ code: "55P03" }).mockResolvedValue(undefined);
    const deferred = vi.fn();
    await applyPreviewBatch([1, 2], write, deferred);
    expect(write.mock.calls).toEqual([[[1, 2]], [[1]], [[2]]]);
    expect(deferred.mock.calls).toEqual([[1, "55P03"]]);
  });
  it("stops immediately for other errors", async () => {
    const error = { code: "42501" };
    const write = vi.fn().mockRejectedValue(error);
    await expect(applyPreviewBatch([1, 2], write, vi.fn())).rejects.toBe(error);
    expect(write).toHaveBeenCalledTimes(1);
  });
});
