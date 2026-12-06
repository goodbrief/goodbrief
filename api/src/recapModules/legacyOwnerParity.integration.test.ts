vi.mock("../lib/llmCredentials.js", async original => ({...await original(), OWNER_USER_ID: "synthetic-edition-owner"}));
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PODCAST_RULE, PREDICTION_RULE, YOUTUBE_RULE } from "../lib/prompts.js";
import type { UserPreferences } from "../lib/userPreferences.js";
import { useBaselineDatabase } from "../test/baselineDatabase.js";
import { composeRecapPrompt } from "./compose.js";
import { legacyPrompt } from "./legacyImport.js";
import { getEdition, importLegacy, listModules } from "./service.js";
import type { RecapItem } from "./types.js";

const fixture = vi.hoisted(() => ({
  db: null as Pool | null,
  sections: [
    { key: "sample_gallery", title: "Sample gallery", rule: "Describe the supplied frames.", type: "rss" },
    { key: "sample_photos", title: "Sample photos", rule: "Attribute each submitted photo.", type: "agent_news" },
  ],
}));
vi.mock("../adapters/registry.js", async importOriginal => ({
  ...await importOriginal<typeof import("../adapters/registry.js")>(),
  recapRules: fixture.sections.map(section => ({
    heading: section.title, prompt: section.rule,
    matches: (item: RecapItem) => item.recap_section === section.key,
  })),
}));
vi.mock("../lib/db.js", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/db.js")>(),
  getPool: () => fixture.db,
  queryRows: async (sql: string, args: unknown[]) => (await fixture.db.query(sql, args)).rows,
}));

// Every allowed block must exist exactly once with its original bytes.
// Equality of the remaining strings retains all other text, whitespace and order.
function removeOnce(prompt: string, block: string) {
  expect(prompt.split(block)).toHaveLength(2);
  return prompt.replace(block, "");
}

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("legacy owner import parity", () => {
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { fixture.db = db; });
  const owner = "synthetic-edition-owner";
  const keys = ["morning", "evening", "sample_weekly"];
  const place = { id: "sample", city: "Sample", lat: 1, lon: 2 };
  const prefs: UserPreferences = {
    recaps: Object.fromEntries(keys.map(key => [key, { customPrompt: "Saved instructions for " + key + "." }])),
    weather: { locations: [place] },
    market_watchlist: { tickers: [] },
    recap_output_language: "fr",
    recap_extras: Object.fromEntries(keys.map(key => [key, {
      weather: { enabled: key === "morning", locations: "all" },
      stocks: { enabled: true, tickers: "all" },
    }])),
  };
  const seed = {
    sectionSnippets: Object.fromEntries(fixture.sections.map(s => [s.key, { title: s.title, snippet: s.rule,
      placement: s.type === "rss" ? "after_body" as const : "end" as const }])),
    editions: { sample_weekly: { defaultPrompt: [YOUTUBE_RULE, PODCAST_RULE].join("\n") } },
  };
  const pool: RecapItem[] = [];

  beforeAll(async () => {
    await fixture.db.query("INSERT INTO profiles(user_id, preferences) VALUES ($1,$2)", [owner, prefs]);
    // Import orders feeds by id. Exercise the opposite order from the legacy registry.
    const ids = [randomUUID(), randomUUID()].sort().reverse();
    for (const [index, section] of fixture.sections.entries()) {
      const result = await fixture.db.query(
        "INSERT INTO feeds(id,user_id,title,url,feed_type,extraction_config) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [ids[index], owner, section.title, "https://example.test/" + section.key, section.type, { recap_section: section.key }],
      );
      pool.push({ feed_id: result.rows[0].id, feed_type: section.type, recap_section: section.key, recap_priority: "high" });
    }
    pool.push({ feed_type: "youtube", ai_summary: "Summary" }, { feed_type: "podcast", ai_summary: "Summary", podcast_transcript_status: "complete" },
      { feed_type: "youtube" }, { feed_type: "polymarket" }, { feed_type: "story" });
    const imported = await importLegacy(owner, { dryRun: false, seed });
    expect(imported.editions.map(edition => edition.key).sort()).toEqual([...keys].sort());
  });

  it.each(keys)("preserves the saved %s prompt, image routing and widget eligibility", async key => {
    const edition = await getEdition(owner, key);
    const modules = await listModules(owner, edition.id);
    const ctx = { language: prefs.recap_output_language, widgetPreferences: prefs,
      deduplication: { system: "\nApply the sample deduplication policy.", context: "" } };
    const result = composeRecapPrompt(edition, modules, pool, ctx);
    expect(modules.find(m => m.key === "main").prompt_snippet).toBe(prefs.recaps[key].customPrompt);
    expect(modules.find(m => m.key === "markets")).toMatchObject({ enabled: false, widget_config: { selection: "shared", tickers: [] } });
    expect(result.widgets.map(w => w.key)).toEqual(key === "morning" ? ["weather"] : []);
    if (key === "morning") expect(result.widgets[0]).toMatchObject({ placement: "after_body", config: { locations: [place] } });

    expect(modules.filter(m => m.kind === "images").map(m => m.key)).toEqual(["sample_photos", "sample_gallery"]);
    let before = legacyPrompt(key, prefs, pool, ctx, seed);
    let after = result.system;
    for (const [i, section] of fixture.sections.entries()) {
      const gallery = section.type === "rss";
      expect(modules.find(m => m.key === section.key)).toMatchObject({
        kind: "images", placement: gallery ? "after_body" : "end", renderer: gallery ? "image_gallery" : "image_thumbnails",
        inputs: { sources: { feed_ids: [pool[i].feed_id] }, claim: "exclusive" },
        image_selector: { from: gallery ? ["content_images", "article_image"] : ["supplied_photo_urls"] },
      });
      expect(result.claims[section.key]).toEqual([i]);
      expect(result.claims.main).not.toContain(i);
      before = removeOnce(before, "\n\n" + section.title + ":\n" + section.rule);
      const header = section.title.toUpperCase() + ' (section "' + section.title + '", placement ' + (gallery ? "after_body" : "end") + "):";
      after = removeOnce(after, "\n\n" + header + "\n" + section.rule);
    }
    const additions = [
      ["YouTube Episodes", "🎬", YOUTUBE_RULE], ["Podcast Episodes", "🎙️", PODCAST_RULE],
      ...(key === "sample_weekly" ? [] : [["Prediction Markets", "📊", PREDICTION_RULE]]),
    ];
    for (const [title, emoji, rule] of additions) {
      const header = title.toUpperCase() + ' (section "' + emoji + " " + title + '", placement after_body):';
      after = removeOnce(after, "\n\n" + header + "\n" + rule);
    }
    expect(after).toBe(before);
  });
});
