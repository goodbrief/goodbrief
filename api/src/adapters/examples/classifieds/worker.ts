import type { Pool } from "pg";
import { escapeHtml } from "../../../lib/html.js";
import { parseListings } from "./parse.js";

export const subtype = "listing_bulletin";

export async function processNextIssue(pool: Pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows: [issue] } = await client.query(
      `SELECT r.id, r.user_id, r.feed_id, r.email_date, left(r.text_body, 16385) AS body
       FROM newsletter_raw_emails r JOIN feeds f ON f.id = r.feed_id AND f.user_id = r.user_id
       WHERE r.status = 'pending' AND f.feed_type = 'newsletter' AND f.feed_subtype = $1
         AND (f.extraction_config->'paused') IS DISTINCT FROM 'true'::jsonb
       ORDER BY r.created_at, r.id LIMIT 1 FOR UPDATE OF r SKIP LOCKED`, [subtype]);
    if (!issue) {
      await client.query("COMMIT");
      return { processed: false };
    }
    const listings = parseListings(issue.body ?? "");
    for (const { key, title } of listings) {
      const content = `<a href="https://example.test/listings/${key}">${escapeHtml(title)}</a>`;
      await client.query(
        `INSERT INTO articles (user_id, feed_id, url, title, content, published_at, content_source)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()), 'newsletter')
         ON CONFLICT (user_id, url) DO NOTHING`,
        [issue.user_id, issue.feed_id, `newsletter://${issue.feed_id}/${key}`, title, content, issue.email_date]);
    }
    await client.query(
      `UPDATE newsletter_raw_emails SET status = $2, listing_count = $3, error = $4,
         processing_finished_at = now() WHERE id = $1`,
      [issue.id, listings.length ? "done" : "failed", listings.length,
        listings.length ? null : "Expected a plain-text issue with listing lines within 16 KiB."]);
    await client.query("COMMIT");
    return { processed: true, listings: listings.length };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
