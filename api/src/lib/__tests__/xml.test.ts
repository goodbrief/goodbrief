import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import {
  decodeEntities,
  stripHtml,
  stripCdata,
  extractExcerpt,
  htmlToTextForAI,
  htmlToRecapText,
  extractImageFromHtml,
  safeDate,
  parseRSSorAtom,
} from "../xml.js";

describe("decodeEntities", () => {
  it("decodes named entities", () => {
    expect(decodeEntities("a &lt; b &gt; c")).toBe("a < b > c");
    expect(decodeEntities("Tom &amp; Jerry")).toBe("Tom & Jerry");
    expect(decodeEntities("&quot;hi&quot;")).toBe('"hi"');
    expect(decodeEntities("it&#39;s")).toBe("it's");
    expect(decodeEntities("it&apos;s")).toBe("it's");
    expect(decodeEntities("a&nbsp;b")).toBe("a b");
  });

  it("decodes numeric decimal entities", () => {
    // &#65; -> 'A', &#233; -> 'é'
    expect(decodeEntities("&#65;&#66;&#67;")).toBe("ABC");
    expect(decodeEntities("caf&#233;")).toBe("café");
  });

  it("decodes hex entities (case-insensitive)", () => {
    // &#x41; -> 'A', &#xE9; / &#xe9; -> 'é'
    expect(decodeEntities("&#x41;")).toBe("A");
    expect(decodeEntities("caf&#xe9;")).toBe("café");
    expect(decodeEntities("caf&#xE9;")).toBe("café");
  });

  it("processes hex before decimal before named in the chain", () => {
    // &amp;lt; : &#x.. no, &#d.. no, &lt; literal not present, &amp; -> & ,
    // leaving the already-passed "&lt;" text untouched -> "&lt;"
    expect(decodeEntities("&amp;lt;")).toBe("&lt;");
  });

  it("leaves malformed / unknown entities untouched", () => {
    expect(decodeEntities("&unknown;")).toBe("&unknown;");
    expect(decodeEntities("&amp")).toBe("&amp"); // no trailing semicolon
    expect(decodeEntities("100% &copy; 2026")).toBe("100% &copy; 2026");
  });
});

describe("stripHtml", () => {
  it("removes tags, decodes entities, collapses whitespace and trims", () => {
    expect(stripHtml("  <p>Hello   <b>World</b></p>  ")).toBe("Hello World");
    expect(stripHtml("<p>Tom &amp; Jerry</p>")).toBe("Tom & Jerry");
  });

  it("handles plain text without tags", () => {
    expect(stripHtml("just  text")).toBe("just text");
  });

  it("returns empty string for tags-only input", () => {
    expect(stripHtml("<br/><hr/>")).toBe("");
  });
});

describe("stripCdata", () => {
  it("unwraps a CDATA section and trims", () => {
    expect(stripCdata("  <![CDATA[hello world]]>  ")).toBe("hello world");
  });

  it("unwraps the HTML-comment-wrapped CDATA variant", () => {
    expect(stripCdata("<!--[CDATA[inner]]-->")).toBe("inner");
  });

  it("returns trimmed text when no CDATA present", () => {
    expect(stripCdata("  no cdata here  ")).toBe("no cdata here");
  });

  it("preserves inner markup including angle brackets", () => {
    expect(stripCdata("<![CDATA[<p>x & y</p>]]>")).toBe("<p>x & y</p>");
  });
});

describe("extractExcerpt", () => {
  it("returns full stripped text when under maxLen", () => {
    expect(extractExcerpt("<p>Short text</p>")).toBe("Short text");
  });

  it("truncates to maxLen and appends ellipsis when longer", () => {
    // 250 'a' chars, default maxLen 200 -> 200 chars + "…"
    const input = "a".repeat(250);
    const out = extractExcerpt(input);
    expect(out).toBe("a".repeat(200) + "…");
    expect(out.length).toBe(201); // 200 chars + 1 ellipsis char
  });

  it("respects a custom maxLen", () => {
    const out = extractExcerpt("abcdefghij", 4);
    expect(out).toBe("abcd…");
  });

  it("does not truncate when exactly maxLen", () => {
    const out = extractExcerpt("abcde", 5);
    expect(out).toBe("abcde");
  });
});

describe("htmlToTextForAI", () => {
  it("keeps link href as LINK: marker (href >= 10 chars)", () => {
    const out = htmlToTextForAI('<a href="https://example.com/page">click</a>');
    // anchor open -> " LINK:https://example.com/page ", text "click", </a> -> " "
    expect(out).toContain("LINK:https://example.com/page");
    expect(out).toContain("click");
  });

  it("keeps img src as IMG: marker (src >= 10 chars)", () => {
    const out = htmlToTextForAI('<img src="https://x.example.com/p.png">');
    expect(out).toContain("IMG:https://x.example.com/p.png");
  });

  it("strips remaining tags and decodes the explicit named entities", () => {
    const out = htmlToTextForAI("<p>Tom &amp; Jerry &lt;3</p>");
    expect(out).toContain("Tom & Jerry <3");
  });

  it("decodes numeric and named entities through the inert DOM parser", () => {
    const out = htmlToTextForAI("A&#8212;B &copy; C");
    expect(out).not.toContain("&#8212;");
    expect(out).not.toContain("&copy;");
    expect(out).toBe("A—B © C");
  });

  it("trims the result", () => {
    expect(htmlToTextForAI("   <p>hi</p>   ")).toBe("hi");
  });

  it("drops hidden elements, comments, non-content tags, and invisible Unicode", () => {
    const html = [
      "<!-- hidden comment -->",
      "<style>body { color: red; } .h { display: none; }</style>",
      "<script>var x = 'secret';</script>",
      "<template>template text</template>",
      "<noscript>noscript text</noscript>",
      '<div class="h">css hidden</div>',
      '<div style="display:none"><a href="https://hidden.example.com/x">Hidden link</a></div>',
      '<span style="visibility:hidden">vis hidden</span>',
      '<p style="font-size:0">size zero</p>',
      '<p style="opacity:0">opacity zero</p>',
      '<div style="width:0;height:0;overflow:hidden">zero box</div>',
      "<span hidden>attr hidden</span>",
      '<span aria-hidden="true">aria hidden</span>',
      `<p>First\u200B\u202E\u2066\u{E0061} paragraph</p><p>Second paragraph</p>`,
    ].join("");
    const out = htmlToTextForAI(html);
    expect(out).toBe("First paragraph\nSecond paragraph");
  });
});

describe("htmlToRecapText", () => {
  it("returns empty string for falsy input", () => {
    expect(htmlToRecapText("")).toBe("");
    expect(htmlToRecapText(null as unknown as string)).toBe("");
  });

  it("drops head/style/script blocks", () => {
    const html =
      "<head><title>T</title></head><style>.x{}</style><script>bad()</script><p>Keep me</p>";
    const out = htmlToRecapText(html);
    expect(out).toBe("Keep me");
    expect(out).not.toContain("bad()");
    expect(out).not.toContain(".x{}");
  });

  it("turns images into [image: alt — src] markers", () => {
    const html = '<p>Look</p><img alt="A cat" src="https://i.example.com/c.jpg">';
    const out = htmlToRecapText(html);
    expect(out).toContain("[image: A cat — https://i.example.com/c.jpg]");
  });

  it("drops 1px tracking pixels (width/height = 1)", () => {
    const html = '<p>Body</p><img width="1" height="1" src="https://t.example.com/px.gif">';
    const out = htmlToRecapText(html);
    expect(out).not.toContain("px.gif");
    expect(out).toContain("Body");
  });

  it("converts block-closers and <br> into newlines", () => {
    const html = "<p>Line one</p><p>Line two</p>";
    const out = htmlToRecapText(html);
    expect(out).toBe("Line one\nLine two");
  });

  it("caps length at maxLen and appends ellipsis", () => {
    const html = "<p>" + "a".repeat(50) + "</p>";
    const out = htmlToRecapText(html, 10);
    // stripped text is 50 'a' then "\n" from </p> closer collapsed/trimmed away.
    // s = "aaaaaaaa...a" length 50 -> slice(0,10) + "…"
    expect(out).toBe("a".repeat(10) + "…");
  });

  it("removes hidden HTML elements, comments, and invisible Unicode while keeping paragraph breaks", () => {
    const html = [
      "<!-- comment -->",
      "<template>hidden template</template>",
      '<div style="display:none"><img alt="hidden" src="https://img.example.com/h.png">hidden</div>',
      '<p style="font-size:0">hidden font</p>',
      '<p style="opacity:0">hidden opacity</p>',
      '<div style="max-height:0;overflow:hidden">hidden box</div>',
      "<p hidden>hidden attr</p>",
      '<p aria-hidden="true">hidden aria</p>',
      `<p>Visible\u200B\u2060\u202E\u{E007F} one</p><p>Visible two</p>`,
    ].join("");
    const out = htmlToRecapText(html);
    expect(out).toBe("Visible one\nVisible two");
  });
});

describe("extractImageFromHtml", () => {
  it("extracts the first img src", () => {
    expect(
      extractImageFromHtml('<p>x</p><img src="https://a.example.com/1.png"/>'),
    ).toBe("https://a.example.com/1.png");
  });

  it("decodes entities in the html before matching (&amp; in attrs)", () => {
    // &amp; -> & inside the surrounding markup; src has no entity here
    expect(
      extractImageFromHtml('<img class="a&amp;b" src="https://a.example.com/2.png">'),
    ).toBe("https://a.example.com/2.png");
  });

  it("returns null when there is no img", () => {
    expect(extractImageFromHtml("<p>no images here</p>")).toBeNull();
  });

  it("returns null for empty input", () => {
    expect(extractImageFromHtml("")).toBeNull();
  });
});

describe("safeDate", () => {
  const now = "2026-07-01T12:00:00.000Z";
  beforeEach(() => { vi.useFakeTimers({ now: new Date(now) }); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(["Thu, 02 Jul 2026 12:00:00 GMT", "2026-07-01T12:00:00.001Z"])(
    "caps a future publication date (%s) at now",
    (date) => { expect(safeDate(date)).toBe(now); },
  );

  it("parses RFC822 with a numeric +0000 offset deterministically", () => {
    // A numeric offset survives the named-timezone stripping in safeDate,
    // so the result is host-timezone-independent.
    expect(safeDate("Mon, 02 Jan 2006 15:04:05 +0000")).toBe(
      "2006-01-02T15:04:05.000Z",
    );
  });

  it("parses ISO 8601 with Z deterministically", () => {
    expect(safeDate("2026-06-11T08:30:00Z")).toBe("2026-06-11T08:30:00.000Z");
  });

  it("parses ISO 8601 with explicit offset", () => {
    // 08:30 +02:00 == 06:30 UTC
    expect(safeDate("2026-06-11T08:30:00+02:00")).toBe(
      "2026-06-11T06:30:00.000Z",
    );
  });

  it("expands two-digit RFC822 years via the regex fix-up", () => {
    // "Mon, 02 Jan 06 15:04 +0000" -> "...2006..." -> 2006-01-02T15:04:00Z
    expect(safeDate("Mon, 02 Jan 06 15:04 +0000")).toBe(
      "2006-01-02T15:04:00.000Z",
    );
  });

  it("falls back to a valid current ISO timestamp for garbage input", () => {
    const before = Date.now();
    const out = safeDate("not-a-real-date");
    const after = Date.now();
    const t = Date.parse(out);
    expect(out).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(after);
  });

  it("falls back to now for null / undefined / empty", () => {
    for (const v of [null, undefined, ""] as const) {
      const before = Date.now();
      const out = safeDate(v);
      const after = Date.now();
      const t = Date.parse(out);
      expect(out).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(t).toBeGreaterThanOrEqual(before);
      expect(t).toBeLessThanOrEqual(after);
    }
  });
});

describe("parseRSSorAtom — RSS", () => {
  const rss = `
    <rss version="2.0">
      <channel>
        <item>
          <title><![CDATA[Big News Today]]></title>
          <link>https://example.com/a</link>
          <description><![CDATA[<p>Read more at <img src="https://img.example.com/pic.jpg"/> the site.</p>]]></description>
          <pubDate>Mon, 02 Jan 2006 15:04:05 +0000</pubDate>
        </item>
      </channel>
    </rss>`;

  it("parses a single RSS item into a ParsedArticle", () => {
    const out = parseRSSorAtom(rss);
    expect(out).toHaveLength(1);
    const a = out[0];
    expect(a.title).toBe("Big News Today");
    expect(a.url).toBe("https://example.com/a");
    // content is the CDATA-unwrapped description html
    expect(a.content).toBe(
      '<p>Read more at <img src="https://img.example.com/pic.jpg"/> the site.</p>',
    );
    // excerpt = stripHtml(desc): tags removed, whitespace collapsed
    expect(a.excerpt).toBe("Read more at the site.");
    // image pulled from the <img> in the description content
    expect(a.image_url).toBe("https://img.example.com/pic.jpg");
    expect(a.published_at).toBe("2006-01-02T15:04:05.000Z");
  });

  it("prefers content:encoded over description for content", () => {
    const xml = `
      <rss><channel><item>
        <title>T</title>
        <link>https://example.com/b</link>
        <description><![CDATA[short desc]]></description>
        <content:encoded><![CDATA[<p>Full body text</p>]]></content:encoded>
        <pubDate>2026-06-11T00:00:00Z</pubDate>
      </item></channel></rss>`;
    const a = parseRSSorAtom(xml)[0];
    expect(a.content).toBe("<p>Full body text</p>");
    // excerpt comes from description, not content
    expect(a.excerpt).toBe("short desc");
  });

  it("applies image precedence: media:content wins over inline img", () => {
    const xml = `
      <rss><channel><item>
        <title>T</title>
        <link>https://example.com/c</link>
        <description><![CDATA[<img src="https://inline.example.com/x.jpg"/>]]></description>
        <media:content url="https://media.example.com/m.jpg" />
      </item></channel></rss>`;
    const a = parseRSSorAtom(xml)[0];
    expect(a.image_url).toBe("https://media.example.com/m.jpg");
  });

  it("applies defaults for a minimal item (missing title/link/date)", () => {
    const xml = `<rss><channel><item><description>hi</description></item></channel></rss>`;
    const before = Date.now();
    const a = parseRSSorAtom(xml)[0];
    const after = Date.now();
    expect(a.title).toBe("Untitled");
    expect(a.url).toBe("");
    expect(a.image_url).toBeNull();
    expect(a.content).toBe("hi");
    // no pubDate -> safeDate(undefined) -> now
    const t = Date.parse(a.published_at);
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(after);
  });

  it("skips RSS items with non-http(s) link schemes and drops non-http(s) image URLs", () => {
    const xml = `
      <rss><channel>
        <item><title>Spoof NL</title><link>newsletter://feed-1/item-1</link><description>body</description></item>
        <item><title>Spoof Note</title><link>note://local-1</link><description>body</description></item>
        <item><title>Bad JS</title><link>javascript:alert(1)</link><description>body</description></item>
        <item>
          <title>Valid</title>
          <link>https://example.com/valid?a=1&amp;b=2</link>
          <description><![CDATA[<img src="javascript:alert(1)"/><p>Safe</p>]]></description>
        </item>
      </channel></rss>`;
    const out = parseRSSorAtom(xml);
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe("Valid");
    expect(out[0].url).toBe("https://example.com/valid?a=1&b=2");
    expect(out[0].image_url).toBeNull();
  });
});

describe("parseRSSorAtom — Atom", () => {
  const atom = `
    <feed xmlns="http://www.w3.org/2005/Atom">
      <entry>
        <title>Atom Title</title>
        <link href="https://example.com/atom-a" />
        <summary>Short summary</summary>
        <content type="html"><img src="https://a.example.com/i.png"/>Body text</content>
        <published>2026-06-11T08:30:00Z</published>
      </entry>
    </feed>`;

  it("parses a single Atom entry into a ParsedArticle", () => {
    const out = parseRSSorAtom(atom);
    expect(out).toHaveLength(1);
    const a = out[0];
    expect(a.title).toBe("Atom Title");
    expect(a.url).toBe("https://example.com/atom-a");
    expect(a.content).toBe(
      '<img src="https://a.example.com/i.png"/>Body text',
    );
    // excerpt = extractExcerpt(summary || content) -> from summary
    expect(a.excerpt).toBe("Short summary");
    // image from content <img src>
    expect(a.image_url).toBe("https://a.example.com/i.png");
    expect(a.published_at).toBe("2026-06-11T08:30:00.000Z");
  });

  it("falls back to <updated> when <published> is absent", () => {
    const xml = `
      <feed><entry>
        <title>U</title>
        <link href="https://example.com/u" />
        <summary>s</summary>
        <updated>2026-06-10T12:00:00Z</updated>
      </entry></feed>`;
    const a = parseRSSorAtom(xml)[0];
    expect(a.published_at).toBe("2026-06-10T12:00:00.000Z");
  });

  it("only parses entries when there are no items (items take priority)", () => {
    const xml = `
      <rss><channel>
        <item><title>Item One</title><link>https://example.com/i</link></item>
      </channel></rss>
      <feed><entry><title>Entry One</title><link href="https://example.com/e"/></entry></feed>`;
    const out = parseRSSorAtom(xml);
    // item branch fills articles, so entry branch is skipped
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe("Item One");
  });

  it("skips Atom entries with non-http(s) link schemes", () => {
    const xml = `
      <feed>
        <entry><title>Spoof NL</title><link href="newsletter://feed-1/1"/><summary>x</summary></entry>
        <entry><title>Spoof Note</title><link href="note://abc"/><summary>x</summary></entry>
        <entry><title>Valid Atom</title><link href="https://example.com/atom-ok"/><summary>ok</summary></entry>
      </feed>`;
    const out = parseRSSorAtom(xml);
    expect(out).toHaveLength(1);
    expect(out[0].url).toBe("https://example.com/atom-ok");
  });
});

describe("parseRSSorAtom — garbage", () => {
  it("returns [] for non-feed text", () => {
    expect(parseRSSorAtom("just some random text, no xml at all")).toEqual([]);
  });

  it("returns [] for empty input", () => {
    expect(parseRSSorAtom("")).toEqual([]);
  });

  it("returns [] for HTML that is neither item nor entry", () => {
    expect(parseRSSorAtom("<html><body><p>hi</p></body></html>")).toEqual([]);
  });
});
