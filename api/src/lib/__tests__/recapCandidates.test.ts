import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

describe("recap readiness production wiring", () => {
  it("uses the shared candidate query for every recap type and source pool", () => {
    const route = readFileSync(new URL("../../routes/digests.ts", import.meta.url), "utf8");
    expect(route).toContain("fetchRecapCandidates(uid, periodStart, periodEnd, false, normalArticleLimit, digestType");
    expect(route).toContain("fetchRecapCandidates(uid, periodStart, periodEnd, true, signalArticleLimit, digestType");
    expect(route).not.toContain("a.published_at >= NOW() - INTERVAL '7 days'");
    expect(route).toContain("buildRecapSourcePredicate(userPrefs.recap_source_filters || {}, digestType");
    expect(route).toContain("body: recapSourceText(a)");
    expect(route).toContain("createRecapInputPreparer({ sources: recapInputs");
    expect(route).not.toContain('htmlToRecapText(a.ai_summary || "", 15000)');
  });
  it("stamps both automatic and manual successful summaries, never arrival/publication dates", () => {
    for (const path of ["publicationProcessing.ts", "podcastProcessing.ts", "../feeds/adapters/youtube.ts", "../routes/stories.ts", "../routes/articles.ts"]) {
      const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
      expect(source, path).toMatch(/recap_ready_at\s*=\s*now\(\)/);
    }
  });
  it("commits summary and processing completion in one statement for podcasts/publications", () => {
    for (const [file, table] of [["podcastProcessing.ts", "podcast_transcripts"], ["publicationProcessing.ts", "publication_issues"]]) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      expect(source).toContain(`WITH completed AS (UPDATE ${table}`);
      expect(source).toContain("FROM completed c WHERE a.id=c.article_id AND a.user_id=c.user_id");
    }
  });
});
