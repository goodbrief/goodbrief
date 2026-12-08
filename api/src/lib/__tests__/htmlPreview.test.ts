import { describe, it, expect } from "vitest";
import { htmlPreview, htmlToVisibleText, newsletterPreview } from "../htmlPreview.js";
import { normalizePreviewText, stripInvisibleUnicode, truncatePreview } from "../previewText.js";
import { parseRSSorAtom } from "../xml.js";
import { parsePodcastFeed } from "../podcastRss.js";

describe("visible previews (all HTML-bearing sources)", () => {
  it("prefers the real NYT and Startup Insider inbox previews, not Outlook metadata", () => {
    const header = '<title>Headline</title><!--[if mso]><xml><o:PixelsPerInch>96</o:PixelsPerInch></xml><![endif]-->';
    expect(newsletterPreview(header + '<div><img alt="" src="https://example.invalid/tracker"/></div><div style="display:none;font-size:1px;color:#fff;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden">Her death was ruled accidental.</div><div>View in browser</div>')).toBe("Her death was ruled accidental.");
    expect(newsletterPreview(header + '<div role="article"><div style="display:none;max-height:0px;overflow:hidden;">Gründer und Investoren diskutieren Wohnraum, Bürokratie und Kapital.</div><p>View in browser</p></div>')).toBe("Gründer und Investoren diskutieren Wohnraum, Bürokratie und Kapital.");
  });
  it("skips empty padding and late hidden footers, including CSS-hidden preheaders", () => {
    expect(newsletterPreview('<div style="display:none;max-height:0">&nbsp;&#847;&#8203;</div><p>Actual body text</p>')).toBe("Actual body text");
    const body = "A substantive opening paragraph that is clearly the content, not header navigation.";
    expect(newsletterPreview('<p>' + body + '</p><div style="display:none;max-height:0">Hidden footer to ignore</div>')).toBe(body);
    expect(newsletterPreview('<style>.preheader{display:none}</style><div class="preheader">Useful inbox introduction</div><p>Body</p>')).toBe("Useful inbox introduction");
  });
  it("excludes newsletter document titles and Outlook's 96-DPI comments", () => {
    const html = '<html><head><title>Headline</title><!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]--></head><body><p>Actual introduction</p><p>Next paragraph</p></body></html>';
    expect(htmlPreview(html)).toBe("Actual introduction Next paragraph");
  });
  it("does not delete legitimate numbers or headlines in the visible body", () => {
    expect(htmlPreview('<title>96 companies</title><h1>96 companies</h1><p>Raised $96 million.</p>')).toBe("96 companies Raised $96 million.");
  });
  it("excludes comments, Office XML, code and non-content elements", () => {
    expect(htmlPreview('<!-- secret --><xml><o:PixelsPerInch>96</o:PixelsPerInch></xml><script>alert(1)</script><style>.a{color:red}</style><template>hidden</template><p>Visible</p>')).toBe("Visible");
  });
  it("ignores nested hidden elements and newsletter padding", () => {
    expect(htmlPreview('<div style="display: none !important"><div>Hidden</div>stuff</div><span hidden>Hidden</span><span aria-hidden="true">Hidden</span><p>&#847;&nbsp;&#8203;Visible</p>')).toBe("Visible");
  });
  it("honors unconditional hidden classes, not conditional media CSS", () => {
    expect(htmlPreview('<style>.preheader { display:none; }</style><div class="preheader">Hidden</div><p>Visible</p>')).toBe("Visible");
    expect(htmlPreview('<style>@media(max-width:600px){p{display:none}}</style><p>Visible</p>')).toBe("Visible");
  });
  it("separates paragraphs, list items, table cells and breaks, not inline words", () => {
    expect(htmlPreview('<p>Cloud<b>flare</b></p><p>Next<br>line</p><ul><li>One</li><li>Two</li></ul><table><tr><td>A</td><td>B</td></tr></table>')).toBe("Cloudflare Next line One Two A B");
  });
  it("decodes all entities including astral emoji before truncating", () => {
    expect(htmlPreview('&#128640; &#x1F600; &euro; &mdash; &copy;')).toBe("🚀 😀 € — ©");
    expect(htmlPreview('&#128640;ABC', 2)).toBe("🚀A…");
  });
  it("preserves literal comparisons, escaped markup and emoji joiners", () => {
    expect(htmlPreview('2 < 3 and 5 > 4')).toBe("2 < 3 and 5 > 4");
    expect(htmlPreview('&lt;b&gt;literal&lt;/b&gt;')).toBe("<b>literal</b>");
    expect(normalizePreviewText("👨‍👩‍👧‍👦")).toBe("👨‍👩‍👧‍👦");
    expect(truncatePreview("€96 million", 3)).toBe("€96…");
  });
  it("does not execute scripts or load external media", () => {
    expect(htmlPreview('<img src="https://example.invalid/tracker"><script>throw new Error("executed")</script><p>Safe</p>')).toBe("Safe");
  });
  it("repairs RSS XML-escaped HTML and content-only descriptions", () => {
    const rows = parseRSSorAtom('<rss><channel><item><title>A</title><description>&lt;p&gt;First&lt;/p&gt;&lt;p&gt;Second &amp;euro;&lt;/p&gt;</description></item><item><title>B</title><content:encoded><![CDATA[<p>Full text</p>]]></content:encoded></item></channel></rss>');
    expect(rows.map((r) => r.excerpt)).toEqual(["First Second €", "Full text"]);
  });
  it("cleans Atom and podcast descriptions through the same path", () => {
    expect(parseRSSorAtom('<feed><entry><title>A</title><summary><![CDATA[<p>First</p><p>Second</p>]]></summary></entry></feed>')[0].excerpt).toBe("First Second");
    const doc = parsePodcastFeed('<rss><channel><title>Show</title><item><title>Episode</title><description><![CDATA[<p>First</p><p>Second &#128640;</p>]]></description><enclosure url="https://example.com/audio.mp3" type="audio/mpeg"/></item></channel></rss>');
    expect(doc.episodes[0].excerpt).toBe("First Second 🚀");
  });
  it("strips invisible filler, zero-width, bidi, and tag characters while preserving ZWNJ, emoji ZWJ, and breaks", () => {
    const dirty = `Hello\u115F\u1160\u17B4\u17B5\u200B\u200D\u200E\u200F\u2060\u2061\u2062\u2063\u2064\u206A\u206F\u3164\uFEFF\uFFA0\u202A\u202E\u2066\u2069\u{E0000}\u{E0061}\u{E007F}\nمی\u200Cخواهم 👨‍👩‍👧‍👦 🏳️‍🌈`;
    expect(stripInvisibleUnicode(dirty)).toBe("Hello\nمی\u200Cخواهم 👨‍👩‍👧‍👦 🏳️‍🌈");
    expect(htmlToVisibleText(`<p>می\u200Cخواهم\u3164\uFFA0</p>`)).toBe("می\u200Cخواهم");
  });
  it("extracts paragraph-preserving visible text and drops hidden inline styles and classes", () => {
    const html = [
      '<p>Lead paragraph</p>',
      '<div style="font-size:0">Hidden font</div>',
      '<div style="font-size:0.5px">Hidden sub-px</div>',
      '<div style="font-size:.5pt">Hidden sub-pt</div>',
      '<div style="opacity:0">Hidden opacity</div>',
      '<div style="width:0;height:0;overflow:hidden">Hidden zero box</div>',
      '<div style="visibility:hidden">Hidden vis</div>',
      '<span style="color:transparent">Hidden transparent</span>',
      '<span style="color:rgba(0, 0, 0, 0)">Hidden rgba</span>',
      '<span style="color:rgb(0 0 0 / 0%)">Hidden rgb slash</span>',
      '<span style="color:hsl(120, 100%, 50%, 0.0)">Hidden hsl</span>',
      '<span style="color:hsla(120 100% 50% / 0)">Hidden hsla</span>',
      '<span style="color:#fff0">Hidden hex4</span>',
      '<span style="color:#12345600">Hidden hex8</span>',
      '<div style="transform:scale(0)">Hidden scale</div>',
      '<div style="transform:scale(1, 0)">Hidden scale y</div>',
      '<div style="transform:scaleX(0.0)">Hidden scaleX</div>',
      '<div style="transform:scaleY(0%)">Hidden scaleY</div>',
      '<div style="transform:scale3d(0, 1, 1)">Hidden scale3d</div>',
      '<div style="transform:translateX(4px) scale(0)">Hidden chained scale</div>',
      '<div style="position:absolute;left:-9999px">Hidden offscreen</div>',
      '<p style="text-indent:-9999px">Hidden indent</p>',
      '<span class="sr-only">Hidden sr</span>',
      '<span class="visually-hidden">Hidden vh-dash</span>',
      '<span class="visuallyhidden">Hidden vh</span>',
      '<span class="offscreen">Hidden offscreen-cls</span>',
      '<div class="preheader">Hidden preheader-cls</div>',
      '<span class="text-transparent">Hidden text-transparent</span>',
      '<div class="hidden">Hidden tw</div>',
      '<noscript>Hidden noscript</noscript>',
      '<p>Second paragraph</p>',
    ].join("");
    expect(htmlToVisibleText(html, { preserveBreaks: true })).toBe("Lead paragraph\nSecond paragraph");
    expect(newsletterPreview('<div class="preheader">Leading inbox summary text</div><p>Body</p>')).toBe("Leading inbox summary text");
  });
  it("preserves legitimate font sizes, opaque or translucent colors, non-zero transforms, and aspect-ratio wrappers", () => {
    const html = [
      '<p style="font-size:1px">One px</p>',
      '<p style="font-size:0.875rem">Normal rem</p>',
      '<p style="font-size:0.85em">Normal em</p>',
      '<p style="color:#000">Hex3</p>',
      '<p style="color:#000000">Hex6</p>',
      '<p style="color:#fff1">Hex4 alpha</p>',
      '<p style="color:#12345601">Hex8 alpha</p>',
      '<p style="color:rgb(255, 255, 0)">Yellow rgb</p>',
      '<p style="color:rgba(0, 0, 0, 0.5)">Half rgba</p>',
      '<p style="color:hsl(120 100% 50% / 50%)">Half hsl</p>',
      '<p style="transform:scale(0.5)">Half scale</p>',
      '<p style="transform:scale3d(1, 1, 0)">Flat z scale</p>',
      '<div style="height:0;padding-bottom:56.25%;overflow:hidden"><p>Wrapper</p></div>',
    ].join("");
    expect(htmlToVisibleText(html, { preserveBreaks: true })).toBe([
      "One px", "Normal rem", "Normal em", "Hex3", "Hex6", "Hex4 alpha", "Hex8 alpha",
      "Yellow rgb", "Half rgba", "Half hsl", "Half scale", "Flat z scale", "Wrapper",
    ].join("\n"));
  });
});
