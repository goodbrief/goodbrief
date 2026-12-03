import { describe, expect, it } from "vitest";
import { normalizeAgentNews } from "../agentNews.js";
const base = { feed_id: "00000000-0000-4000-8000-000000000001", delivery_id: "daily-2026-10-14",
  title: "Research", content_markdown: "## Findings\n\nA complete report." };
describe("Agent News input", () => {
  it("creates a stable channel-bound idempotency URL and readable excerpt", () => {
    const a = normalizeAgentNews(base);
    expect(normalizeAgentNews({ ...base }).url).toBe(a.url);
    expect(normalizeAgentNews({ ...base, feed_id: "00000000-0000-4000-8000-000000000002" }).url).not.toBe(a.url);
    expect(a.excerpt).toBe("Findings A complete report.");
  });
  it.each([[], ["https://example.com"], ["javascript:alert(1)"], null, undefined, "https://example.com"].map(references => ({ references })))("rejects the retired references field without silently dropping sources (%#)", ({ references }) => {
    expect(() => normalizeAgentNews({ ...base, references })).toThrow("references is not supported. Put descriptive source links");
  });
  it("preserves inline links without appending anonymous references", () => {
    const content = "Findings from [Acme annual report](https://example.com/report).";
    expect(normalizeAgentNews({ ...base, content_markdown: content }).content).toBe(content);
  });
  it("preserves author-defined numbered citations and named bibliography unchanged", () => {
    const content = "Revenue rose [1](https://example.com/report).\n\n## References\n\n1. [Acme — Annual report](https://example.com/report)";
    expect(normalizeAgentNews({ ...base, content_markdown: content }).content).toBe(content);
  });
  it("does not create an appendix when no citations are supplied", () => {
    expect(normalizeAgentNews(base).content).toBe(base.content_markdown);
  });
  it("normalizes timestamps", () => {
    expect(normalizeAgentNews({ ...base, published_at: "2026-10-14T12:00:00+02:00" }).published).toBe("2026-10-14T10:00:00.000Z");
  });
  it.each([
    { content_markdown: " " }, { content_markdown: "x".repeat(100001) }, { title: "x\u0000" },
    { feed_id: "../other" }, { delivery_id: "" }, { published_at: "yesterday" }, { content_markdown: "文".repeat(90000) },
  ])("rejects invalid input case %#", patch => {
    expect(() => normalizeAgentNews({ ...base, ...patch })).toThrow();
  });
});
