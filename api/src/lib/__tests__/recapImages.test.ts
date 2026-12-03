vi.mock("../../adapters/registered.js", () => ({ adapters: [{ suppliedPhotos: { section: "sample_gallery", fallbackTitle: "Photo" } }] }));
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const cache = vi.hoisted(() => vi.fn());
vi.mock("../imageCache.js", () => ({ cacheImageViaDirectFetch: cache }));
import { cachedRecapVisuals, prepareRecapVisuals, renderRecapEmailGallery, suppliedXPhotos, suppliedXPhotoUrl } from "../recapImages.js";
const photo = "https://pbs.twimg.com/media/HWyR5s1WEAAw4n2.jpg";
const preview = "https://pbs.twimg.com/news_img/2119881687438155776/k_e0OQcX?format=jpg&name=orig";
const cached = (letter: string) => `https://api-app.goodbrief.co/api/storage/cached-image/${letter.repeat(40)}.jpg`;
const article = { id: "car", title: "2026 Volkswagen T-Roc Hybrid", feed_type: "agent_news", recap_section: "sample_gallery", image_url: null,
  content: `![T-Roc Hybrid](${photo})\n\n![Link preview](${preview})\n[Original article](https://www.netcarshow.com/volkswagen/2026-t-roc_hybrid/)` };
beforeEach(() => { vi.clearAllMocks(); cache.mockImplementation(async (url: string) => cached(url === photo ? "a" : "b")); });
afterEach(() => vi.restoreAllMocks());
describe("delivered X images in the shared recap gallery", () => {
  it("extracts the delivered photo and query-string link preview in order, with captions", () => {
    expect(suppliedXPhotos(article.content, article.title)).toEqual([
      { url: photo, caption: "T-Roc Hybrid", alt: "T-Roc Hybrid" }, { url: preview, caption: "Link preview", alt: "Link preview" },
    ]);
  });
  it("supports inert HTML and escaped captions, deduplicates and never follows prose links", () => {
    const content = `<img src="${preview.replace(/&/g, "&amp;")}" alt="Car &amp; detail">\n![](${preview})\n[another photo](${photo})`;
    expect(suppliedXPhotos(content, "Fallback title")).toEqual([{ url: preview, caption: "Car & detail", alt: "Car & detail" }]);
    expect(suppliedXPhotos(`![](${photo})`, "Fallback title")[0].alt).toBe("Fallback title");
  });
  it.each(["http://pbs.twimg.com/media/a.jpg", "https://pbs.twimg.com.evil.test/media/a.jpg", "https://user:@pbs.twimg.com/media/a.jpg",
    "https://pbs.twimg.com:8443/media/a.jpg", "https://127.0.0.1/media/a.jpg", "https://storage.googleapis.com/private/photo.jpg?token=secret",
    "https://www.netcarshow.com/photo.jpg", "javascript:alert(1)", "data:image/png;base64,xxx", "https://pbs.twimg.com/media/a.svg",
    "https://pbs.twimg.com/profile_images/a.jpg", "https://pbs.twimg.com/media/a.jpg?token=secret", "https://pbs.twimg.com/media/a.jpg#x"])("rejects unsafe or non-photo URLs: %s", url => {
    expect(suppliedXPhotoUrl(url)).toBeNull();
    expect(suppliedXPhotos(`![Car](${url})`, "Car")).toEqual([]);
  });
  it("does not treat code, comments or script/template contents as supplied photos", () => {
    const img = `![Car](${photo})`;
    expect(suppliedXPhotos(`\`\`\`md\n${img}\n\`\`\`\n<!-- ${img} -->\n\`${img}\`\n<script>${img}</script><template>${img}</template>`, "Car")).toEqual([]);
  });
  it("rehosts exact supplied images once through the existing direct cache, never a publisher page", async () => {
    const [visual] = await prepareRecapVisuals([article]);
    expect(cache.mock.calls.map(([url]) => url)).toEqual([photo, preview]);
    expect(visual).toMatchObject({ imageUrl: cached("a"), imageUrls: [cached("a"), cached("b")], gallery: [{ url: cached("a"), caption: "T-Roc Hybrid" }, { url: cached("b"), caption: "Link preview" }] });
  });
  it("requires explicit source configuration and does not change RSS/other Agent News behavior", async () => {
    const results = await prepareRecapVisuals([{ ...article, recap_section: null }, { ...article, feed_type: "rss" }]);
    expect(results).toEqual([{}, {}]); expect(cache).not.toHaveBeenCalled();
  });
  it("keeps validated supplied images visible if caching fails, with bounded safe diagnostics", async () => {
    cache.mockRejectedValue(new Error("secret diagnostic must not be logged"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await prepareRecapVisuals([article]))[0].gallery?.map(p => p.url)).toEqual([photo, preview]);
    expect(warn).toHaveBeenCalledWith(expect.any(String), { count: 2 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret diagnostic");
  });
  it("preserves old cache galleries, SRF captions/portrait pairing and the existing photo bounds", () => {
    const content = Array.from({ length: 14 }, (_, i) => `<img src="${cached(String(i))}" alt="Photo &amp; ${i}" data-portrait="1">`).join("");
    const car = { title: "Car", image_url: cached("a"), content };
    expect(cachedRecapVisuals(car).gallery).toHaveLength(4);
    const srf = cachedRecapVisuals({ ...car, recap_section: "bilder_der_woche" });
    expect(srf.gallery).toHaveLength(12); expect(srf.gallery![0]).toMatchObject({ caption: "Photo & 0", portrait: true });
  });
  it("renders real images with accessible alt text and email-safe layout, not Markdown placeholders", async () => {
    const visuals = await prepareRecapVisuals([article]);
    const html = renderRecapEmailGallery(visuals[0].gallery!);
    expect(html).toContain(`<img src="${cached("a")}" alt="T-Roc Hybrid"`);
    expect(html).toContain("width:100%;height:auto"); expect(html).not.toContain("![");
    const paired = renderRecapEmailGallery([{ url: cached("a"), alt: 'Car "detail"', portrait: true }, { url: cached("b"), portrait: true }]);
    expect(paired).toContain('role="presentation"'); expect(paired).toContain('width="50%"'); expect(paired).toContain('alt="Car &quot;detail&quot;"');
  });
});
