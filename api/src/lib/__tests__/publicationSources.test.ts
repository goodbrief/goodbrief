import { describe, expect, it } from "vitest";
import {
  isSwissquoteMagazineArchive,
  listPublicationAdapters,
  parsePdfPublicationFeed,
  parseSwissquoteMagazineArchive,
  resolvePublicationAdapter,
  selectPublicationCandidatesForSync,
  shouldThrottlePublicationSync,
  validatePublicationFeedConfig,
} from "../publicationSources.js";

describe("Swissquote publication source", () => {
  it("accepts only the supported archive URL", () => {
    expect(isSwissquoteMagazineArchive("https://www.swissquote.com/en-ch/private/inspire/swissquote-magazine/previous-issues")).toBe(true);
    expect(isSwissquoteMagazineArchive("https://www.swissquote.com/en-ch/private/inspire/swissquote-magazine/previous-issues/")).toBe(true);
    expect(isSwissquoteMagazineArchive("http://www.swissquote.com/en-ch/private/inspire/swissquote-magazine/previous-issues")).toBe(false);
    expect(isSwissquoteMagazineArchive("https://www.swissquote.com.evil.test/en-ch/private/inspire/swissquote-magazine/previous-issues")).toBe(false);
  });

  it("publishes one safe registry descriptor with the preset defaults", () => {
    const adapter = listPublicationAdapters().find((item) => item.id === "swissquote");
    expect(adapter?.defaultTitle).toBe("Swissquote Magazine");
    expect(adapter?.defaultPrompt).toContain("cover DOSSIER");
    expect(adapter?.capabilities).toContain("cover image");
    expect(Object.keys(adapter || {})).not.toContain("parse");
    expect(Object.keys(adapter || {})).not.toContain("matches");
  });

  it("reads escaped media objects from the server-rendered archive payload", () => {
    const html = String.raw`<script>self.__next_f.push([1,"{\"type\":\"media--magazine\",\"lang\":\"en\",\"title\":\"Gambling: a booming industry\",\"cover\":{\"src\":\"/api/internal/media/get-media?filename=magazines/2026-06/Cover.jpg\",\"alt\":\"\"},\"file\":{\"src\":\"/api/internal/media/get-media?filename=magazines/2026-06/SQ3_EN_Epaper.pdf\",\"alt\":\"\"},\"issue\":99,\"index\":0,\"date\":\"2026-06-20\"}"])</script>`;
    expect(parseSwissquoteMagazineArchive(html)).toEqual([{
      title: "Gambling: a booming industry",
      pdfUrl: "https://www.swissquote.com/api/internal/media/get-media?filename=magazines/2026-06/SQ3_EN_Epaper.pdf",
      publishedAt: "2026-06-20T00:00:00.000Z",
      issueNumber: "99",
      coverImageUrl: "https://www.swissquote.com/api/internal/media/get-media?filename=magazines/2026-06/Cover.jpg",
      description: "Swissquote Magazine issue 99",
    }]);
  });
});

describe("generic PDF publication feeds", () => {
  it("detects generic and manual adapters and rejects incompatible overrides", () => {
    expect(resolvePublicationAdapter("https://example.test/issues.xml").id).toBe("pdf_feed");
    expect(resolvePublicationAdapter("publication://manual/user", "manual_upload").id).toBe("manual_upload");
    expect(() => resolvePublicationAdapter("https://example.test/issues.xml", "manual_upload")).toThrow(/cannot handle/);
    expect(validatePublicationFeedConfig("https://example.test/issues.xml", { publication_adapter: "pdf_feed", publication_model: "vendor/model" })).toBeNull();
    expect(validatePublicationFeedConfig("https://example.test/issues.xml", { publication_adapter: "pdf_feed", publication_model: "bad model" })).toMatch(/valid model/);
  });
  it("discovers RSS PDF enclosures and Atom PDF links", () => {
    const xml = `<?xml version="1.0"?>
      <rss><channel><item><title>Annual &amp; audited report</title>
        <pubDate>Thu, 20 Aug 2026 12:00:00 +0000</pubDate>
        <description><![CDATA[<p>The complete issue.</p>]]></description>
        <enclosure url="/issues/annual.pdf?download=1" type="application/pdf" />
      </item></channel></rss>
      <feed><entry><title>Journal 7</title><updated>2026-07-01T08:00:00Z</updated>
        <link rel="enclosure" type="application/pdf" href="https://cdn.example.test/journal-7.pdf" />
      </entry></feed>`;
    const result = parsePdfPublicationFeed(xml, "https://publisher.example.test/feed.xml");
    expect(result).toHaveLength(2);
    expect(result.map((item) => item.pdfUrl)).toEqual([
      "https://publisher.example.test/issues/annual.pdf?download=1",
      "https://cdn.example.test/journal-7.pdf",
    ]);
    expect(result[0].title).toBe("Annual & audited report");
    expect(result[0].description).toBe("The complete issue.");
  });

  it("does not turn PDFs mentioned only inside article prose into issues", () => {
    const xml = `<rss><channel><item><title>Post</title><description>See https://example.test/file.pdf</description><link>https://example.test/post</link></item></channel></rss>`;
    expect(parsePdfPublicationFeed(xml, "https://example.test/feed")).toEqual([]);
  });

  it("ignores PDF enclosures and links with non-http(s) URL schemes", () => {
    const xml = `<rss><channel>
      <item><title>Spoof</title><enclosure url="newsletter://feed/issue.pdf" type="application/pdf" /></item>
      <item><title>File</title><enclosure url="file:///etc/issue.pdf" type="application/pdf" /></item>
      <item><title>Valid</title><enclosure url="https://example.test/issue.pdf" type="application/pdf" /></item>
    </channel></rss>`;
    const parsed = parsePdfPublicationFeed(xml, "https://example.test/feed");
    expect(parsed.map((item) => item.pdfUrl)).toEqual(["https://example.test/issue.pdf"]);
  });
});

describe("publication sync admission", () => {
  const candidate = (name: string, date: string) => ({
    title: name,
    pdfUrl: `https://publisher.example.test/${name}.pdf`,
    publishedAt: `${date}T00:00:00.000Z`,
  });

  it("makes initial historical import explicit and bounded", () => {
    const candidates = [
      candidate("newest", "2026-06-01"),
      candidate("middle", "2026-05-01"),
      candidate("oldest", "2026-04-01"),
      candidate("archive", "2010-01-01"),
    ];
    expect(selectPublicationCandidatesForSync(candidates, [], 3).map((item) => item.title))
      .toEqual(["oldest", "middle", "newest"]);
  });

  it("admits only entries before the known frontier on later syncs", () => {
    const candidates = [
      candidate("new-release", "2026-07-01"),
      candidate("known", "2026-06-01"),
      candidate("old-unseen", "2010-01-01"),
    ];
    const existing = [{
      sourceUrl: "https://publisher.example.test/known.pdf",
      publishedAt: "2026-06-01T00:00:00.000Z",
    }];
    expect(selectPublicationCandidatesForSync(candidates, existing, 3).map((item) => item.title))
      .toEqual(["new-release"]);
  });

  it("uses a bounded date frontier when a publisher truncates known URLs", () => {
    const candidates = [
      candidate("newest", "2026-08-01"),
      candidate("newer", "2026-07-01"),
      candidate("old-unseen", "2010-01-01"),
    ];
    const existing = [{
      sourceUrl: "https://publisher.example.test/no-longer-listed.pdf",
      publishedAt: "2026-06-01T00:00:00.000Z",
    }];
    expect(selectPublicationCandidatesForSync(candidates, existing, 3).map((item) => item.title))
      .toEqual(["newer", "newest"]);
  });

  it("bounds a large forward catch-up without stranding later releases", () => {
    const newIssues = Array.from({ length: 12 }, (_, index) =>
      candidate(`new-${index}`, `2026-${String(12 - index).padStart(2, "0")}-01`));
    const known = candidate("known", "2025-12-01");
    const existing = [{ sourceUrl: known.pdfUrl, publishedAt: known.publishedAt }];
    const selected = selectPublicationCandidatesForSync([...newIssues, known], existing, 3);
    expect(selected).toHaveLength(10);
    expect(selected.map((item) => item.title)).toEqual([
      "new-11", "new-10", "new-9", "new-8", "new-7",
      "new-6", "new-5", "new-4", "new-3", "new-2",
    ]);
  });

  it("enforces the configured automatic-check interval", () => {
    const now = new Date("2026-08-29T12:00:00.000Z");
    expect(shouldThrottlePublicationSync(24, "2026-08-29T11:00:00.000Z", now)).toBe(true);
    expect(shouldThrottlePublicationSync(24, "2026-08-28T11:59:59.000Z", now)).toBe(false);
    expect(shouldThrottlePublicationSync(0, "2026-08-29T11:00:00.000Z", now)).toBe(false);
  });
});
