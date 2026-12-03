import { describe, it, expect, vi } from "vitest";

// WhatsNew.tsx imports the http client which transitively imports firebase-auth
// (which calls initializeApp at module load). Mock that import graph so pulling
// in the component module is fully inert — we only exercise the pure
// pickThumbsForLine helper.
vi.mock("@/lib/firebase-auth", () => ({
  getIdToken: vi.fn(async () => null),
}));
vi.mock("@/lib/preferencesApi", () => ({
  saveUserPreferences: vi.fn(async () => undefined),
}));

import { pickThumbsForLine } from "@/components/WhatsNew";

// Minimal ArticleRef shape (ref + url/title/source required by the interface;
// imageUrl/imageUrls optional). Only ref + image fields matter to the helper.
const mk = (ref: number, extra: Partial<{ imageUrl: string; imageUrls: string[] }> = {}) => ({
  ref,
  title: `t${ref}`,
  source: `s${ref}`,
  url: `https://e.com/${ref}`,
  ...extra,
});

describe("pickThumbsForLine", () => {
  it("returns up to 3 imageUrls for the cited ref", () => {
    const refs = [mk(1, { imageUrls: ["a", "b", "c", "d"] })];
    // Line cites [[1]] -> ref 1 has 4 imageUrls -> sliced to first 3.
    expect(pickThumbsForLine("see this [[1]]", refs)).toEqual(["a", "b", "c"]);
  });

  it("returns all imageUrls when there are fewer than 3", () => {
    const refs = [mk(2, { imageUrls: ["only"] })];
    expect(pickThumbsForLine("a [[2]] b", refs)).toEqual(["only"]);
  });

  it("falls back to [imageUrl] when imageUrls is absent", () => {
    const refs = [mk(3, { imageUrl: "single.jpg" })];
    expect(pickThumbsForLine("text [[3]] more", refs)).toEqual(["single.jpg"]);
  });

  it("falls back to [imageUrl] when imageUrls is present but empty", () => {
    // imageUrls.length is 0 (falsy) so the first branch is skipped and the
    // imageUrl branch is taken.
    const refs = [mk(4, { imageUrls: [], imageUrl: "fallback.jpg" })];
    expect(pickThumbsForLine("[[4]]", refs)).toEqual(["fallback.jpg"]);
  });

  it("returns null when the cited ref has no thumbnail", () => {
    const refs = [mk(5)];
    expect(pickThumbsForLine("no thumb [[5]]", refs)).toBeNull();
  });

  it("returns null when there is no [[N]] citation in the line", () => {
    const refs = [mk(1, { imageUrls: ["a"] })];
    expect(pickThumbsForLine("plain text without citation", refs)).toBeNull();
  });

  it("returns null when the cited ref number does not exist in refs", () => {
    const refs = [mk(1, { imageUrls: ["a"] })];
    expect(pickThumbsForLine("missing [[9]]", refs)).toBeNull();
  });

  it("picks the first thumb-bearing ref when multiple are cited", () => {
    // [[1]] has no image, [[2]] has imageUrls. The loop skips ref 1 (no thumb)
    // and returns ref 2's images.
    const refs = [mk(1), mk(2, { imageUrls: ["x", "y"] })];
    expect(pickThumbsForLine("[[1]] then [[2]]", refs)).toEqual(["x", "y"]);
  });

  it("returns the first cited ref's images even if a later ref also has some", () => {
    const refs = [mk(1, { imageUrls: ["first"] }), mk(2, { imageUrls: ["second"] })];
    // matchAll yields [[1]] before [[2]]; ref 1 has imageUrls -> returned.
    expect(pickThumbsForLine("[[1]] and [[2]]", refs)).toEqual(["first"]);
  });
});
