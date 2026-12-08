import { describe, it, expect, vi } from "vitest";

// safeFetch does a DNS-resolving SSRF check; route it to the (mockable) global
// fetch so gate tests can serve synthetic pages for fake hosts.
vi.mock("../ssrf.js", () => ({
  safeFetch: (url: string, init?: RequestInit) => vi.mocked(globalThis.fetch)(url, init),
}));

import { extractMainContent, htmlToText, isPaywalled, fetchReadableArticle } from "../articleExtract.js";

const LOREM = "Word ".repeat(200).trim(); // ~1000 chars of text

describe("extractMainContent", () => {
  it("prefers <article> when present", () => {
    const html = `<html><body><div class="sidebar">junk</div><article><p>${LOREM}</p></article></body></html>`;
    const out = extractMainContent(html, "https://x.test");
    expect(out).toContain(LOREM);
    expect(out).not.toContain("sidebar");
  });

  it("skips tiny class-matched div fragments (nested layout) and falls back to body", () => {
    // deutsche-startups regression: <div class="postHead"> matches the class
    // heuristic but the lazy regex captures only a 535-char header fragment.
    const html =
      `<html><body>` +
      `<div class="postHead"><a><h4>#Ticker</h4></a></div>` + // first closing div ends the lazy match
      `<div class="mainText"><p>${LOREM}</p><p>${LOREM}</p><p>${LOREM}</p></div>` +
      `</body></html>`;
    const out = extractMainContent(html, "https://x.test");
    const text = htmlToText(out);
    // Must NOT be just the tiny header fragment — the real content must survive.
    expect(text.length).toBeGreaterThan(1000);
    expect(out).toContain(LOREM);
  });

  it("accepts a class-matched div when it carries real content", () => {
    const html = `<html><body><div class="entry-content"><p>${LOREM}</p></div><div class="footer-junk">tiny</div></body></html>`;
    const out = extractMainContent(html, "https://x.test");
    expect(out).toContain(LOREM);
    expect(out).not.toContain("footer-junk");
  });

  it("promotes publisher lazy-load data-src into the inline image src", () => {
    const html = `<html><body><article><p>${LOREM}</p>` +
      `<img src="https://cdn.tech.eu/uploads/assets/techeu-lazy-load.jpeg" class="lazyload" alt="Uplift Ventures" ` +
      `data-src="https://cdn.tech.eu/uploads/2026/09/uplift.png" data-sizes="auto" ` +
      `data-srcset="https://cdn.tech.eu/uploads/2026/09/uplift.png 1280w, https://cdn.tech.eu/uploads/2026/09/uplift_240x135.png 240w">` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://tech.eu");
    expect(out).toContain('src="https://cdn.tech.eu/uploads/2026/09/uplift.png"');
    expect(out).not.toContain("techeu-lazy-load.jpeg");
    expect(out).not.toContain("data-src=");
    expect(out).not.toContain("data-srcset=");
  });

  it("uses the shared lazy-image priority and resolves relative URLs", () => {
    const html = `<html><body><article><p>${LOREM}</p>` +
      `<img src="data:image/gif;base64,placeholder" data-lazy="/lazy.jpg" data-src="//cdn.example.com/src.jpg" data-original="/original.jpg">` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://publisher.example");
    expect(out).toContain('src="https://publisher.example/original.jpg"');
    expect(out).not.toContain("data-original=");
  });

  it("prefers a lazy srcset candidate over a placeholder src", () => {
    const html = `<html><body><article><p>${LOREM}</p>` +
      `<img src="https://publisher.example/placeholder.jpg" data-srcset="/real.jpg 1280w, /small.jpg 240w">` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://publisher.example");
    expect(out).toContain('src="https://publisher.example/real.jpg"');
    expect(out).not.toContain("placeholder.jpg");
  });

  it("rejects structured responsive-image metadata instead of making it a relative URL", () => {
    const html = `<html><body><article><p>${LOREM}</p>` +
      `<img data-src="[&quot;https:\\/\\/img.youtube.com\\/vi\\/abc\\/0.jpg&quot;]" alt="video card">` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://www.themoscowtimes.com");
    expect(out).not.toContain('src="https://www.themoscowtimes.com/[');
    expect(out).toContain("data-src=");
  });

  it.each([
    "https://tech.eu/v8/img/bg_comment.svg",
    "https://cdn.printfriendly.com/buttons/printfriendly-button.png",
    "https://www.businessinsider.com/public/assets/logos/placeholder.png",
  ])("does not promote publisher UI artwork from %s", (lazyUrl) => {
    const html = `<html><body><article><p>${LOREM}</p><img data-src="${lazyUrl}" alt="page UI"></article></body></html>`;
    const out = extractMainContent(html, "https://publisher.example");
    expect(out).not.toContain(`<img src="${lazyUrl}"`);
  });

  it("removes Startupticker partner-logo anchors before lazy-image promotion", () => {
    const html = `<html><body><article><p>${LOREM}</p>` +
      `<a href="https://partner.example" class="link-partner"><img class="lazy" data-src="https://cdn.startupticker.ch/partner.png" alt="Partner"></a>` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://www.startupticker.ch");
    expect(out).not.toContain("partner.png");
    expect(out).not.toContain("link-partner");
  });

  it("promotes genuine data-URI lazy images used by article publishers", () => {
    const html = `<html><body><article><p>${LOREM}</p>` +
      `<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP" data-src="https://cdn.publisher.example/figure.jpg" alt="Scientific figure">` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://publisher.example");
    expect(out).toContain('src="https://cdn.publisher.example/figure.jpg"');
    expect(out).not.toContain("data:image/gif");
  });

  it("strips hidden elements, non-content tags, comments, and invisible Unicode during extraction", () => {
    const html = `<html><body><article>` +
      `<p>Visible\u200B\u202E\u{E0061} start ${LOREM}</p>` +
      `<!-- hidden comment -->` +
      `<div style="display: none !important">Hidden display</div>` +
      `<span style="visibility:hidden">Hidden vis</span>` +
      `<p style="font-size:0">Hidden font</p>` +
      `<p style="opacity:0">Hidden opacity</p>` +
      `<div style="width:0;height:0;overflow:hidden">Hidden box</div>` +
      `<div hidden>Hidden attr</div>` +
      `<span aria-hidden="true">Hidden aria</span>` +
      `<template>Hidden template</template>` +
      `<noscript>Hidden noscript</noscript>` +
      `<style>.x{color:red}</style >` +
      `<p>Visible end</p>` +
      `</article></body></html>`;
    const out = extractMainContent(html, "https://publisher.example");
    expect(out).toContain("Visible start");
    expect(out).toContain("Visible end");
    for (const hidden of [
      "hidden comment", "Hidden display", "Hidden vis", "Hidden font",
      "Hidden opacity", "Hidden box", "Hidden attr", "Hidden aria",
      "Hidden template", "Hidden noscript", ".x{color:red}",
      "\u200B", "\u202E", "\u{E0061}",
    ]) {
      expect(out).not.toContain(hidden);
    }
    expect(htmlToText(out)).toContain("Visible start");
    expect(htmlToText(out)).toContain("\nVisible end");
  });
});

describe("class-based content_selector", () => {
  it("extracts the full balanced element despite nested divs, excluding surrounding junk", () => {
    // deutsche-startups case: article body in <div class="wysiwyg"> with nested
    // divs inside; menus/job ads/sidebar outside. A lazy regex would stop at the
    // first nested </div>; balanced extraction must capture the whole container.
    const html =
      `<html><body>` +
      `<div class="menu"><ul><li class="menu-item">Nav</li></ul></div>` +
      `<div class="wysiwyg"><div class="imageContainer"><img src="/x.jpg"></div>` +
      `<p>${LOREM}</p><p>${LOREM}</p><p>${LOREM}</p></div>` +
      `<div class="sidebarContent">job ads stepstone</div>` +
      `</body></html>`;
    const out = extractMainContent(html, "https://x.test", { content_selector: ".wysiwyg" });
    expect(out).toContain(LOREM);
    expect(out).toContain("imageContainer"); // nested div survived (not truncated)
    expect(out).not.toContain("menu-item");
    expect(out).not.toContain("sidebarContent");
  });

  it("concatenates comma-separated selectors in order (featured image + body)", () => {
    const html =
      `<html><body>` +
      `<div class="imageContainer"><img src="https://x.test/hero.jpg" alt="hero"></div>` +
      `<div class="wysiwyg"><p>${LOREM}</p></div>` +
      `<div class="imageContainer"><img src="https://x.test/popular-thumb.jpg"></div>` +
      `</body></html>`;
    const out = extractMainContent(html, "https://x.test", { content_selector: ".imageContainer,.wysiwyg" });
    expect(out).toContain("hero.jpg"); // first imageContainer only
    expect(out).toContain(LOREM);
    expect(out).not.toContain("popular-thumb.jpg");
    expect(out.indexOf("hero.jpg")).toBeLessThan(out.indexOf(LOREM)); // order preserved
  });

  it("falls back to generic heuristics when the class is absent", () => {
    const html = `<html><body><article><p>${LOREM}</p></article></body></html>`;
    const out = extractMainContent(html, "https://x.test", { content_selector: ".wysiwyg" });
    expect(out).toContain(LOREM);
  });
});

describe("usability gate (via fetchReadableArticle)", () => {
  const SENTENCES = "Das ist ein ganzer Satz mit Inhalt. ".repeat(80); // ~2900 chars, 80 sentences
  const LINKSOUP = "Nav Item Menu Link Startseite Sport Wetter ".repeat(70); // ~3000 chars, no sentences

  function mockPage(body: string) {
    globalThis.fetch = async () => ({ ok: true, text: async () => `<html><body><article>${body}</article></body></html>`, headers: { get: () => null } } as unknown as Response);
  }

  it("accepts text-rich pages without <p> markup (SRF quote/list articles)", async () => {
    mockPage(`<div class="quotes"><span>${SENTENCES}</span></div>`);
    expect((await fetchReadableArticle("https://x.test/a")).usable).toBe(true);
  });

  it("rejects link-soup: many chars but no sentences and no paragraphs", async () => {
    mockPage(`<ul><li>${LINKSOUP}</li></ul>`);
    expect((await fetchReadableArticle("https://x.test/b")).usable).toBe(false);
  });
});

describe("isPaywalled", () => {
  it("two textual indicators → paywalled", () => {
    expect(isPaywalled("some premium content here")).toBe(false);
    expect(isPaywalled("premium content and a paywall notice")).toBe(true);
  });
  it("CSS utility classes alone do NOT flag text-rich pages (a16z false positive)", () => {
    const rich = '<div class="pointer-events-none invisible"></div>' + "<p>Real sentence here. </p>".repeat(150);
    expect(isPaywalled(rich)).toBe(false);
  });
  it("CSS classes + short text → blurred-teaser paywall", () => {
    const teaser = '<div class="pointer-events-none blur(4px)">short teaser</div>';
    expect(isPaywalled(teaser)).toBe(true);
  });
  it("one textual + one CSS indicator → paywalled", () => {
    expect(isPaywalled('<div class="invisible">subscribe to read the rest</div>')).toBe(true);
  });
});
