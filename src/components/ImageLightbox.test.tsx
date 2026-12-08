import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ImageLightbox, { dedupeImages } from "./ImageLightbox";

vi.mock("@/lib/http", () => ({ http: { get: vi.fn(), post: vi.fn() } }));

describe("ImageLightbox URL and referrer hardening", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("keeps http(s) and cached-image URLs while dropping unsafe schemes", () => {
    const cached = "/api/storage/cached-image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg";
    expect(dedupeImages([
      "https://example.com/a.jpg?w=1200",
      "https://example.com/a.jpg?w=400",
      cached,
      "data:image/png;base64,AAAA",
      "blob:https://example.com/1",
      "javascript:alert(1)",
    ])).toEqual(["https://example.com/a.jpg?w=1200", cached]);
  });

  it("probes extracted images with no-referrer and drops unsafe preview images", async () => {
    const probed: Array<{ src: string; referrerPolicy: string }> = [];
    const OriginalImage = globalThis.Image;
    class MockImage {
      referrerPolicy = "";
      naturalWidth = 800;
      naturalHeight = 600;
      onload: (() => void) | null = null;
      set src(value: string) {
        probed.push({ src: value, referrerPolicy: this.referrerPolicy });
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal("Image", MockImage);
    try {
      const html = `${"<p>Body text padding.</p>".repeat(12)}<img src="https://example.com/large.jpg"><img src="data:image/png;base64,AAAA">`;
      render(<ImageLightbox previewImage="data:image/png;base64,AAAA" articleId="art-1" articleUrl="https://example.com/post" cachedContent={html} contentSource="web" onClose={() => {}} />);
      await waitFor(() => expect(probed).toEqual([{ src: "https://example.com/large.jpg", referrerPolicy: "no-referrer" }]));
      await waitFor(() => expect(document.body.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer"));
    } finally {
      vi.stubGlobal("Image", OriginalImage);
    }
  });
});
