import { readFileSync } from "node:fs";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { useBaselineDatabase } from "../../test/baselineDatabase.js";

const migration = (direction: "up" | "down") => readFileSync(new URL(
  `../../../../tools/db/migrations/search-articles-full.${direction}.sql`, import.meta.url), "utf8");

describe.skipIf(!process.env.MCP_TEST_DATABASE_URL)("search_articles_full", () => {
  let pool: Pool;
  useBaselineDatabase(process.env.MCP_TEST_DATABASE_URL, db => { pool = db; });

  it("filters all three match sources by feed and owner on the baseline and after upgrade", async () => {
    await pool.query(`
      INSERT INTO profiles (user_id) VALUES ('owner-a'), ('owner-b');
      INSERT INTO feeds (title, user_id, url, feed_subtype) VALUES
        ('ordinary', 'owner-a', 'https://example.com/ordinary', NULL),
        ('classifieds', 'owner-a', 'https://example.com/classifieds', 'classifieds'),
        ('other', 'owner-b', 'https://example.com/other', NULL);
      INSERT INTO articles (feed_id, user_id, title, url)
        SELECT f.id, f.user_id, kind, f.url || '/' || kind FROM feeds f
        CROSS JOIN (VALUES ('needle'), ('chat'), ('transcript')) AS fixture(kind);
      INSERT INTO article_comments (article_id, user_id, content)
        SELECT id, user_id, '__ai_chat__{"role":"user","text":"needle"}' FROM articles WHERE title='chat';
      INSERT INTO podcast_transcripts (article_id, feed_id, user_id, audio_url, transcript_text)
        SELECT id, feed_id, user_id, url, 'needle' FROM articles WHERE title='transcript';
    `);
    const matches = async () => (await pool.query<{ url: string }>(
      "SELECT url FROM public.search_articles_full('owner-a', 'needle') ORDER BY url",
    )).rows.map(row => row.url);
    const urls = (feed: string) => ["chat", "needle", "transcript"].map(kind => `https://example.com/${feed}/${kind}`);
    const baseline = await matches();
    expect(baseline).toEqual(urls("ordinary"));

    await pool.query(migration("down"));
    expect(await matches()).toEqual([...urls("classifieds"), ...urls("ordinary")]);
    await pool.query(migration("up"));
    await pool.query(migration("up"));
    expect(await matches()).toEqual(baseline);
  });
});
