import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_PUBLICATION_CHUNKS,
  PublicationInputBudgetError,
  pdfChunks,
  publicationSummaryHtml,
  resolvePublicationAIConfig,
  type PublicationSummary,
} from "../publicationProcessing.js";
import { PdfOutputTooLarge } from "../pdfWorker.js";
import { processingFailureReason } from "../processingFailures.js";

describe("publication issue fallback HTML", () => {
  it("keeps structured visual evidence and escapes untrusted model text", () => {
    const summary: PublicationSummary = {
      issue_title: "Issue <99>", issue_label: "99", executive_summary: "Overview & context",
      key_metrics: [{ label: "Market", value: "$4.2bn", context: "Chart <source>", page: "8" }],
      dossier: { title: "Cover", thesis: "Thesis", chapters: [{ title: "Chapter", pages: "20-23", summary: "Details", key_points: ["Point <one>"] }] },
      sections: [{ title: "Interview", section_type: "Portrait", pages: "12", summary: "Summary", key_points: [] }],
      highlighted_companies: [{ name: "A&B", ticker: "AB", context: "Context", investment_case: "Case", risks: "Risk", pages: "30" }],
      visual_findings: [{ title: "Demand chart", visual_type: "line chart", pages: "9", evidence: "2025: 12%", takeaway: "Growing" }],
      bottom_line: "Bottom <line>",
    };
    const html = publicationSummaryHtml(summary);
    expect(html).toContain("Tables, charts and graphics");
    expect(html).toContain("2025: 12%");
    expect(html).toContain("A&amp;B");
    expect(html).toContain("Point &lt;one&gt;");
    expect(html).not.toContain("<line>");
  });
});

describe("publication AI configuration", () => {
  it("inherits registry structure and global model until a source overrides them", () => {
    const inherited = resolvePublicationAIConfig(
      { model_preferences: { publication_summary: "gemini-3.8-flash" } },
      "https://www.swissquote.com/en-ch/private/inspire/swissquote-magazine/previous-issues",
      { publication_adapter: "swissquote" },
    );
    expect(inherited.model).toBe("gemini-3.8-flash");
    expect(inherited.sourcePrompt).toContain("cover DOSSIER");

    const overridden = resolvePublicationAIConfig(
      { model_preferences: { publication_summary: "gemini-3.8-flash" } },
      "https://www.swissquote.com/en-ch/private/inspire/swissquote-magazine/previous-issues",
      { publication_adapter: "swissquote", publication_model: "vendor/model", publication_prompt: "My structure" },
    );
    expect(overridden.model).toBe("vendor/model");
    expect(overridden.sourcePrompt).toBe("My structure");
  });
});

describe("publication PDF chunk bounds", () => {
  it("stops cleanly with PublicationInputBudgetError when bisection exceeds the chunk cap", async () => {
    const workDir = await mkdtemp(join(tmpdir(), "gb-pub-chunks-"));
    try {
      const binary = vi.fn(async (_op: "slice" | "render", first: number, last?: number) => {
        if ((last ?? first) > first) throw new PdfOutputTooLarge("slice too large");
        return Buffer.from("%PDF-1.4\npage");
      });
      await expect(
        pdfChunks({ binary }, join(workDir, "issue.pdf"), 50 * 1024 * 1024, MAX_PUBLICATION_CHUNKS + 5, workDir),
      ).rejects.toBeInstanceOf(PublicationInputBudgetError);
      const err = new PublicationInputBudgetError("document exceeds the 30-chunk visual analysis limit");
      expect(processingFailureReason(err)).toBe(err.message);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
