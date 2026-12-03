import { describe, it, expect } from "vitest";
import {
  imageScore,
  isPlausibleImageUrl,
  absolutize,
  evenlySampleIndices,
  pickArticleImages,
  pickNetCarShowGalleryImages,
  buildGalleryHtml,
  pickRokkaGalleryItems,
} from "../articleImages.js";

// ---------------------------------------------------------------------------
// pickRokkaGalleryItems — SRF-style Rokka galleries: resolve data-image-id via
// the pattern (the <img src> is a lazy placeholder), capture figcaption +
// orientation from the aspect-ratio.
// ---------------------------------------------------------------------------
const SRF_FIGURE = (id: string, ar: string, caption: string, src: string) =>
  `<figure class="image-figure" data-app-image>
     <div class="image js-image image--with-ratio" style="aspect-ratio: ${ar};" data-image-provider="rokka" data-image-id="${id}">
       <picture><img class="image__img" alt="${caption}" loading="lazy" src="data:image/gif;base64,PLACEHOLDER"></picture>
     </div>
     <figcaption class="media-caption media-caption--image-figure">
       <span class="h-offscreen">Legende:</span>
       <span class="media-caption__description" data-app-image-description>${caption}</span>
       <span class="media-caption__source" data-app-image-source>${src}</span>
     </figcaption>
   </figure>`;

describe("pickRokkaGalleryItems", () => {
  const PATTERN = "https://www.srf.ch/static/cms/images/1280w/{id}.webp";
  const html = `<main>${SRF_FIGURE("2d35d0", "1.334", "Ein Bär im Zoo.", "KEYSTONE")}${SRF_FIGURE("aa11bb", "0.75", "Hochformat-Foto.", "AP")}</main>`;

  it("resolves the Rokka id through the pattern (ignores the data: placeholder src)", () => {
    const items = pickRokkaGalleryItems(html, 12, PATTERN);
    expect(items.map((i) => i.url)).toEqual([
      "https://www.srf.ch/static/cms/images/1280w/2d35d0.webp",
      "https://www.srf.ch/static/cms/images/1280w/aa11bb.webp",
    ]);
    expect(items.some((i) => i.url.includes("data:"))).toBe(false);
  });

  it("captures the figcaption description + source", () => {
    const items = pickRokkaGalleryItems(html, 12, PATTERN);
    expect(items[0].caption).toBe("Ein Bär im Zoo.");
    expect(items[0].source).toBe("KEYSTONE");
  });

  it("marks portrait (aspect-ratio < 1) vs landscape", () => {
    const items = pickRokkaGalleryItems(html, 12, PATTERN);
    expect(items[0].portrait).toBeUndefined(); // 1.334 = landscape
    expect(items[1].portrait).toBe(true); // 0.75 = portrait
  });

  it("even-samples down to count and dedupes repeated ids", () => {
    const dup = `<main>${SRF_FIGURE("x", "1.5", "a", "s")}${SRF_FIGURE("x", "1.5", "a", "s")}</main>`;
    expect(pickRokkaGalleryItems(dup, 12, PATTERN)).toHaveLength(1);
  });
});

describe("pickNetCarShowGalleryImages", () => {
  const first = "25dc4408a7d11be909d1614bec8842118c4c869a24235336f41861ba72a46a891bf38ea176e2772a91823c004";
  const second = "755cf4382731ab8909d1319bdc48d211bc3c06da5463f316d428614a82942a698b838ea176e2772a91823c004";
  const html = `<script>var thz=${JSON.stringify([first, second, "hh"])};var thzMo='Lexus-IS_350_Special_Appearance_Package-2027';</script>`;

  it("decodes public gallery paths without the browser token that breaks Web Unlocker", () => {
    expect(pickNetCarShowGalleryImages(html, 10, "https://www.netcarshow.com/lexus/2027-is_350_special_appearance_package/")).toEqual([
      "https://www.netcarshow.com/Lexus-IS_350_Special_Appearance_Package-2027-1280-f186a7b61f35229848148e46d0e1da04d2.jpg",
      "https://www.netcarshow.com/Lexus-IS_350_Special_Appearance_Package-2027-1280-886298462d1f65d03b1d4d93d08a323f57.jpg",
    ]);
  });

  it("is strictly scoped to NetCarShow pages", () => {
    expect(pickNetCarShowGalleryImages(html, 10, "https://publisher.example/article")).toEqual([]);
  });
});

describe("buildGalleryHtml with captions", () => {
  it("emits a figure + figcaption + alt when a caption is present, data-portrait for portraits", () => {
    const out = buildGalleryHtml([{ url: "https://c/x.webp", caption: 'A "quote" & more', source: "AP", portrait: true }]);
    expect(out).toContain('<figure class="gb-figure">');
    expect(out).toContain('alt="A &quot;quote&quot; &amp; more"');
    expect(out).toContain('data-portrait="1"');
    expect(out).toContain('<figcaption class="gb-caption">A &quot;quote&quot; &amp; more <span class="gb-caption-src">AP</span></figcaption>');
  });

  it("falls back to a bare <img> when there is no caption (unchanged NetCarShow output)", () => {
    expect(buildGalleryHtml([{ url: "https://c/x.jpg" }])).toBe(
      '<div class="article-gallery"><img loading="lazy" src="https://c/x.jpg" alt="" /></div>',
    );
  });
});

// ---------------------------------------------------------------------------
// imageScore — pure ranking heuristic.
//   +10  large/hero/original/full/huge/xl/xxl/cover hint  /[-_](?:...)[-_.]/i
//   +5   4-digit width hint                               /[-_]\d{4}[-_.]/i
//   -5   thumb/tiny/preview                               /[-_](?:thumb(nail)?|tiny|preview)[-_.]/i
// ---------------------------------------------------------------------------
describe("imageScore", () => {
  it("rewards large/hero variant hints (+10)", () => {
    expect(imageScore("https://x.com/photo-large-.jpg")).toBe(10);
    expect(imageScore("https://x.com/photo-hero-.jpg")).toBe(10);
    expect(imageScore("https://x.com/photo_original_.jpg")).toBe(10);
    expect(imageScore("https://x.com/photo-cover-.jpg")).toBe(10);
    // case-insensitive
    expect(imageScore("https://x.com/photo-HERO-.jpg")).toBe(10);
  });

  it("rewards an embedded 4-digit width hint (+5)", () => {
    expect(imageScore("https://x.com/car-1600-.jpg")).toBe(5);
    expect(imageScore("https://x.com/car_1920_.jpg")).toBe(5);
  });

  it("penalizes thumbnail naming conventions (-5)", () => {
    expect(imageScore("https://x.com/car-thumb-.jpg")).toBe(-5);
    expect(imageScore("https://x.com/car-thumbnail-.jpg")).toBe(-5);
    expect(imageScore("https://x.com/car-tiny-.jpg")).toBe(-5);
    expect(imageScore("https://x.com/car-preview-.jpg")).toBe(-5);
  });

  it("scores a plain image with no hints at 0", () => {
    expect(imageScore("https://x.com/car.jpg")).toBe(0);
  });

  it("ranks large/hero/width-hint above thumbs", () => {
    const hero = imageScore("https://x.com/car-hero-.jpg"); // 10
    const wide = imageScore("https://x.com/car-1600-.jpg"); // 5
    const plain = imageScore("https://x.com/car.jpg"); // 0
    const thumb = imageScore("https://x.com/car-thumb-.jpg"); // -5
    expect(hero).toBeGreaterThan(wide);
    expect(wide).toBeGreaterThan(plain);
    expect(plain).toBeGreaterThan(thumb);
  });

  it("combines a width hint with a thumb penalty (5 + -5 = 0)", () => {
    // both a 4-digit hint and a thumb token present
    expect(imageScore("https://x.com/car-1280-thumb-.jpg")).toBe(0);
  });

  // REGRESSION: a Rolls-Royce "...Black_Badge..." gallery URL must NOT be
  // treated as chrome ("badge" was wrongly in CHROME_PATTERNS, now removed).
  // It must remain a plausible image AND not be score-penalized as chrome — its
  // embedded width hint should give it a positive score like any real photo.
  it("REGRESSION: a Black_Badge gallery URL scores as a real image", () => {
    const url =
      "https://www.netcarshow.com/img/Rolls-Royce-Spectre_Black_Badge_Series_II-2025-1280.jpg";
    expect(isPlausibleImageUrl(url)).toBe(true); // not rejected as chrome
    expect(imageScore(url)).toBe(5); // -1280. width hint, no penalty
    expect(imageScore(url)).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// isPlausibleImageUrl — must be a known raster extension AND not chrome.
//   ext gate:   /\.(jpe?g|png|webp|avif|gif)(?:$|\?)/i
//   chrome gate:/icon|logo|social|pixel|tracking|spacer|sprite|favicon|gtm|gtag|googletag/i
// ---------------------------------------------------------------------------
describe("isPlausibleImageUrl", () => {
  it("accepts jpg/jpeg/png/webp/avif/gif", () => {
    expect(isPlausibleImageUrl("https://x.com/a.jpg")).toBe(true);
    expect(isPlausibleImageUrl("https://x.com/a.jpeg")).toBe(true);
    expect(isPlausibleImageUrl("https://x.com/a.png")).toBe(true);
    expect(isPlausibleImageUrl("https://x.com/a.webp")).toBe(true);
    expect(isPlausibleImageUrl("https://x.com/a.avif")).toBe(true);
    expect(isPlausibleImageUrl("https://x.com/a.gif")).toBe(true);
  });

  it("accepts an image extension followed by a query string", () => {
    expect(isPlausibleImageUrl("https://x.com/a.jpg?w=800")).toBe(true);
  });

  it("rejects non-image extensions", () => {
    expect(isPlausibleImageUrl("https://x.com/a.svg")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/a.html")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/page")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/a.mp4")).toBe(false);
  });

  it("rejects chrome/tracking assets even with a valid extension", () => {
    expect(isPlausibleImageUrl("https://x.com/logo.png")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/favicon.png")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/social-share.jpg")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/tracking-pixel.gif")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/sprite.png")).toBe(false);
    expect(isPlausibleImageUrl("https://x.com/icon-menu.png")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// absolutize — new URL(url, base).toString(), null on throw.
// ---------------------------------------------------------------------------
describe("absolutize", () => {
  const base = "https://cars.example.com/article/page";

  it("resolves an absolute-path relative URL against the base origin", () => {
    expect(absolutize("/img/a.jpg", base)).toBe(
      "https://cars.example.com/img/a.jpg",
    );
  });

  it("resolves a path-relative URL against the base directory", () => {
    // base dir is /article/ → 'photo.jpg' becomes /article/photo.jpg
    expect(absolutize("photo.jpg", base)).toBe(
      "https://cars.example.com/article/photo.jpg",
    );
  });

  it("inherits the scheme for a protocol-relative URL", () => {
    expect(absolutize("//cdn.example.com/a.jpg", base)).toBe(
      "https://cdn.example.com/a.jpg",
    );
  });

  it("passes an already-absolute URL through unchanged", () => {
    expect(absolutize("https://other.com/a.jpg", base)).toBe(
      "https://other.com/a.jpg",
    );
  });

  it("returns null when the URL cannot be resolved (junk base)", () => {
    // a relative URL against an unparseable base throws → null
    expect(absolutize("/a.jpg", "not a valid base")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// evenlySampleIndices(total, n) — n evenly spaced unique indices in [0,total).
//   total <= n → [0..total-1]; else floor(i * total/n) for i in [0,n).
// ---------------------------------------------------------------------------
describe("evenlySampleIndices", () => {
  it("spreads n samples across a larger total", () => {
    expect(evenlySampleIndices(30, 5)).toEqual([0, 6, 12, 18, 24]);
  });

  it("floors fractional steps", () => {
    // step = 10/3 = 3.333 → floor(0), floor(3.33), floor(6.67)
    expect(evenlySampleIndices(10, 3)).toEqual([0, 3, 6]);
  });

  it("returns every index when n >= total", () => {
    expect(evenlySampleIndices(3, 5)).toEqual([0, 1, 2]);
    expect(evenlySampleIndices(5, 5)).toEqual([0, 1, 2, 3, 4]);
  });

  it("returns [] when n is 0", () => {
    expect(evenlySampleIndices(5, 0)).toEqual([]);
  });

  it("returns [] when total is 0", () => {
    expect(evenlySampleIndices(0, 5)).toEqual([]);
    expect(evenlySampleIndices(0, 0)).toEqual([]);
  });

  it("produces unique, ascending indices", () => {
    const out = evenlySampleIndices(100, 7);
    expect(new Set(out).size).toBe(out.length);
    for (let i = 1; i < out.length; i++) {
      expect(out[i]).toBeGreaterThan(out[i - 1]);
    }
  });
});

// ---------------------------------------------------------------------------
// pickArticleImages — end-to-end extraction + scoring + sampling.
// ---------------------------------------------------------------------------
describe("pickArticleImages", () => {
  // The gallery div holds five <img> tags; one is a logo (chrome → dropped).
  // A sixth image lives OUTSIDE the gallery so the scoped vs whole-page paths
  // produce observably different output.
  const HTML = `
    <html><body>
      <header><img src="/img/site-logo.png" /></header>
      <div class="gallery">
        <img src="/img/car-hero-.jpg" />
        <img src="/img/car-1600-.jpg" />
        <img src="/img/car-thumb-.jpg" />
        <img src="/img/badge-logo.png" />
        <img src="/img/car-plain.jpg" />
      </div>
      <figure><img src="/img/outside-2048-.jpg" /></figure>
    </body></html>`;
  const base = "https://cars.example.com/articles/rolls";

  it("scopes to the gallery selector, drops chrome, and ranks by score", () => {
    // gallerySelector '.gallery' → only the 5 imgs inside the div are scanned.
    // 'badge-logo.png' is dropped by CHROME (logo), 'car-thumb' kept but ranked
    // last. Score order: hero(10) > 1600(5) > plain(0) > thumb(-5).
    const out = pickArticleImages(HTML, 4, base, ".gallery");
    expect(out).toEqual([
      "https://cars.example.com/img/car-hero-.jpg",
      "https://cars.example.com/img/car-1600-.jpg",
      "https://cars.example.com/img/car-plain.jpg",
      "https://cars.example.com/img/car-thumb-.jpg",
    ]);
    // the outside-gallery image is NOT present in scoped mode
    expect(out).not.toContain("https://cars.example.com/img/outside-2048-.jpg");
  });

  it("even-samples a scoped gallery down to count", () => {
    // candidates sorted: [hero, 1600, plain, thumb]; count=2 → indices [0, 2]
    const out = pickArticleImages(HTML, 2, base, ".gallery");
    expect(out).toEqual([
      "https://cars.example.com/img/car-hero-.jpg",
      "https://cars.example.com/img/car-plain.jpg",
    ]);
  });

  it("treats an explicit selector as authoritative when it matches nothing", () => {
    expect(pickArticleImages(HTML, 10, base, ".no-such-class")).toEqual([]);
  });

  it("falls back to whole-page scan when no selector is given", () => {
    const out = pickArticleImages(HTML, 10, base);
    expect(out).toContain("https://cars.example.com/img/outside-2048-.jpg");
    expect(out).toContain("https://cars.example.com/img/car-hero-.jpg");
    // chrome dropped everywhere
    expect(out).not.toContain("https://cars.example.com/img/site-logo.png");
    expect(out).not.toContain("https://cars.example.com/img/badge-logo.png");
  });

  it("dedups identical resolved URLs", () => {
    const dupHtml = `
      <div class="g">
        <img src="/img/a.jpg" />
        <img src="/img/a.jpg" />
        <img src="/img/b.jpg" />
      </div>`;
    const out = pickArticleImages(dupHtml, 10, base, ".g");
    expect(out).toEqual([
      "https://cars.example.com/img/a.jpg",
      "https://cars.example.com/img/b.jpg",
    ]);
  });

  it("captures data-src lazy-load attributes", () => {
    const lazyHtml = `
      <div class="g">
        <img data-src="/img/lazy-hero-.jpg" />
        <img data-original="/img/lazy-orig.png" />
      </div>`;
    const out = pickArticleImages(lazyHtml, 10, base, ".g");
    expect(out).toContain("https://cars.example.com/img/lazy-hero-.jpg");
    expect(out).toContain("https://cars.example.com/img/lazy-orig.png");
  });

  it("REGRESSION: prefers NetCarShow's signed visible src over its lazy decoy", () => {
    const netCarShowHtml = `
      <div class="g">
        <img class="pvI"
          src="/Lincoln-Corsair_Hybrid-2027-1280-5fdd91762aa243c104b5e44730bc7f73ed.jpg"
          data-src="/Lincoln-Corsair_Hybrid-2027-Front_Three-Quarter.ecc7f8f0.jpg" />
      </div>`;
    expect(pickArticleImages(netCarShowHtml, 10, "https://www.netcarshow.com/lincoln/2027-corsair_hybrid/", "img.pvI")).toEqual([
      "https://www.netcarshow.com/Lincoln-Corsair_Hybrid-2027-1280-5fdd91762aa243c104b5e44730bc7f73ed.jpg",
    ]);
  });

  it("falls back to src when a preferred lazy-load attribute is not a plausible image URL", () => {
    const placeholderHtml = `
      <div class="g">
        <img data-src="data:image/gif;base64,PLACEHOLDER" src="/img/real-photo.jpg" />
      </div>`;
    expect(pickArticleImages(placeholderHtml, 10, base, ".g")).toEqual([
      "https://cars.example.com/img/real-photo.jpg",
    ]);
  });

  it("returns [] when the page has no plausible images", () => {
    const noneHtml = `<div class="g"><img src="/img/logo.png" /></div>`;
    expect(pickArticleImages(noneHtml, 5, base, ".g")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// buildGalleryHtml — wraps rehosted URLs in a lazy <img> grid; "" when empty.
// ---------------------------------------------------------------------------
describe("buildGalleryHtml", () => {
  it("returns an empty string for no images", () => {
    expect(buildGalleryHtml([])).toBe("");
  });

  it("wraps a single image in the gallery container", () => {
    expect(buildGalleryHtml(["https://cdn/x.jpg"])).toBe(
      '<div class="article-gallery"><img loading="lazy" src="https://cdn/x.jpg" alt="" /></div>',
    );
  });

  it("joins multiple images with newlines inside one container", () => {
    expect(buildGalleryHtml(["https://cdn/a.jpg", "https://cdn/b.jpg"])).toBe(
      '<div class="article-gallery"><img loading="lazy" src="https://cdn/a.jpg" alt="" />\n' +
        '<img loading="lazy" src="https://cdn/b.jpg" alt="" /></div>',
    );
  });
});
