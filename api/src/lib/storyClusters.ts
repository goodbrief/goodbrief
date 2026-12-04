import { chronologicalArticlePredicate } from "./articleSearch.js";
/* Top-stories clustering: one cheap LLM pass over the last-24h All Articles
 * window that (a) groups articles covering the SAME story across feeds and
 * languages (SRF German + English tech press) and (b) scores each story's
 * importance 1-10. Runs at the tail of every sync-all pass (hourly cron +
 * manual sync) for users with preferences.top_stories_enabled — one call per
 * run on Flash (~90 titles ≈ pennies/month). Multi-source coverage is the
 * core importance signal; Techmeme membership is an explicit editorial boost.
 */

import { getPool, queryRows } from "./db.js";
import { logError } from "./errorLogger.js";
import { callLLM } from "./llm.js";
import { getUserPrefs } from "./gemini.js";
import { DEFAULT_FEATURE_PROMPTS } from "./featurePrompts.js";
import { getModelPreference } from "./aiModels.js";

const WINDOW_HOURS = 24;
const MAX_ARTICLES = 150;
// flash-lite handles this fine (verified 2026-07-11 against a 3.5-flash run:
// same top clusters, same cross-language grouping) at a fraction of the cost.

// Stable section vocabulary for the Top view (top stories render flat, the
// long tail groups under these). Fixed enum so headers don't drift run-to-run.
export const CLUSTER_CATEGORIES = [
  "AI & Tech", "Startups & Funding", "Business & Markets", "World & Politics",
  "Switzerland", "Sports", "Science & Health", "Culture & Lifestyle", "Other",
] as const;

export interface ClusterRunResult {
  status: "ok" | "skipped" | "error";
  clusters?: number;
  articles?: number;
  reason?: string;
}

type RawCluster = { title: string; importance: number; category?: string; indexes: number[] };

/** Parse the structured response, accepting the known `results` alias and
 * salvaging complete objects from a response truncated mid-array. */
export function parseClusterResponse(responseText: string): RawCluster[] {
  const text = responseText.replace(/^```json\s*|```\s*$/g, "");
  try {
    const parsed = JSON.parse(text.slice(text.indexOf("{")));
    const clusters = parsed.clusters || parsed.results || [];
    if (Array.isArray(clusters) && clusters.length > 0) return clusters;
  } catch {
    // Fall through to truncated-response salvage.
  }
  const salvaged: RawCluster[] = [];
  for (const m of text.matchAll(/\{[^{}]*"indexes"\s*:\s*\[[^\]]*\][^{}]*\}/g)) {
    try { salvaged.push(JSON.parse(m[0])); } catch { /* skip fragment */ }
  }
  if (salvaged.length === 0) {
    throw new Error(`unparseable cluster response (${responseText.slice(0, 120)})`);
  }
  return salvaged;
}

export async function clusterTopStories(userId: string): Promise<ClusterRunResult> {
  try {
    // Explicit opt-in: this pass can be token-heavy, so an unset preference
    // must never spend the user's key or expose a non-functional UI toggle.
    const prefs = await getUserPrefs(userId);
    if (prefs.top_stories_enabled !== true) return { status: "skipped", reason: "disabled" };
    const clusterModel = getModelPreference(prefs, "story_clusters");
    const clusterPrompt = prefs.custom_prompts?.story_clusters?.trim() || DEFAULT_FEATURE_PROMPTS.story_clusters;

    // Same population as the All Articles view (exclude_from_all respected),
    // minus notes and structured feeds. published_at drives the window — created_at would
    // resurface old articles from freshly-imported feeds.
    const rows = await queryRows(
      `SELECT a.id, a.title, a.excerpt, f.title AS feed_title
       FROM articles a JOIN feeds f ON f.id = a.feed_id
       WHERE a.user_id = $1
         AND a.published_at > NOW() - INTERVAL '${WINDOW_HOURS} hours'
         AND NOT COALESCE(f.exclude_from_all, false)
         AND COALESCE(f.feed_type, 'rss') NOT IN ('notes')
         AND ${chronologicalArticlePredicate}
         AND f.url NOT LIKE 'bookmarks://%'
       ORDER BY a.published_at DESC
       LIMIT ${MAX_ARTICLES}`,
      [userId],
    );
    if (rows.length < 5) return { status: "skipped", reason: `only ${rows.length} articles in window` };

    const list = rows
      .map((r, i) => {
        const excerpt = String(r.excerpt || "").replace(/\s+/g, " ").slice(0, 160);
        return `[${i}] (${r.feed_title}) ${r.title}${excerpt ? ` — ${excerpt}` : ""}`;
      })
      .join("\n");

    const result = await callLLM({
      model: clusterModel,
      userId,
      feature: "story-clusters",
      executionMode: "automatic",
      // Generous: 3.5-flash THINKING tokens count against maxOutputTokens —
      // 8192 truncated the JSON mid-array on the first prod run (2026-07-11).
      maxTokens: 24576,
      system:
        `${clusterPrompt}\n\nRequired output rules (always apply):\n` +
        `- category: exactly one of ${JSON.stringify(CLUSTER_CATEGORIES)}. Category is separate section metadata; never merge stories because they share one.\n` +
        "- Return the required structured clusters array. Every article index must appear exactly once.",
      messages: [{ role: "user", content: `Articles from the last 24 hours:\n\n${list}` }],
      responseSchema: {
        type: "object",
        properties: {
          clusters: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                importance: { type: "integer" },
                category: { type: "string", enum: [...CLUSTER_CATEGORIES] },
                indexes: { type: "array", items: { type: "integer" } },
              },
              required: ["title", "importance", "category", "indexes"],
            },
          },
        },
        required: ["clusters"],
      },
    });

    const rawClusters = parseClusterResponse(result.text);
    let clusters = rawClusters.filter(
      (cl) => cl && Array.isArray(cl.indexes) && cl.indexes.length > 0 && cl.title,
    );
    if (clusters.length === 0) throw new Error("LLM returned zero clusters");

    // Garbage-bucket guard (model-agnostic): smaller models like to dump the
    // long tail into one "Miscellaneous" cluster (3.1-flash-lite put 83/126
    // articles there on first run). A real same-story cluster in a personal
    // feed set never exceeds ~a dozen articles — explode oversized or
    // roundup-titled buckets into low-importance singletons instead.
    const MAX_REAL_CLUSTER = 15;
    const BUCKET_TITLE = /miscellaneous|various|other news|roundup|everything else|sonstige/i;
    clusters = clusters.flatMap((cl) => {
      if (cl.indexes.length <= MAX_REAL_CLUSTER && !BUCKET_TITLE.test(cl.title)) return [cl];
      return cl.indexes.map((i) => ({
        title: rows[i] ? String(rows[i].title).slice(0, 300) : "",
        importance: Math.min(Number(cl.importance) || 1, 2),
        category: cl.category,
        indexes: [i],
      })).filter((c) => c.title);
    });

    // Replace the user's clusters atomically (dedicated client — the pooled
    // query() helper can't span BEGIN/COMMIT). ON DELETE SET NULL detaches old
    // article links, and stale cluster_ids from articles that left the window
    // die with their cluster rows.
    const client = await getPool().connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM story_clusters WHERE user_id = $1`, [userId]);
      let linked = 0;
      const seen = new Set<number>();
      for (const cl of clusters) {
        const ids = cl.indexes
          .filter((i) => Number.isInteger(i) && i >= 0 && i < rows.length && !seen.has(i))
          .map((i) => { seen.add(i); return rows[i].id; });
        if (ids.length === 0) continue;
        const importance = Math.min(Math.max(Math.round(Number(cl.importance) || 1), 1), 10);
        const category = CLUSTER_CATEGORIES.some(category => category === cl.category) ? cl.category : "Other";
        const inserted = await client.query(
          `INSERT INTO story_clusters (user_id, title, importance, category) VALUES ($1, $2, $3, $4) RETURNING id`,
          [userId, String(cl.title).slice(0, 300), importance, category],
        );
        await client.query(
          `UPDATE articles SET cluster_id = $1 WHERE id = ANY($2::uuid[]) AND user_id = $3`,
          [inserted.rows[0].id, ids, userId],
        );
        linked += ids.length;
      }
      await client.query("COMMIT");
      return { status: "ok", clusters: clusters.length, articles: linked };
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } catch (err: unknown) {
    await logError({
      source: "cron",
      functionName: "story-clusters",
      userId,
      message: `cluster pass failed: ${(err as Error)?.message || String(err)}`,
      error: err,
    });
    return { status: "error", reason: (err as Error)?.message || String(err) };
  }
}

/** All users with the feature enabled — for the sync-all tail. */
export async function usersWithTopStories(): Promise<string[]> {
  const rows = await queryRows(
    `SELECT user_id FROM profiles WHERE COALESCE((preferences->>'top_stories_enabled')::boolean, FALSE)`,
    [],
  );
  return rows.map((r) => r.user_id);
}
