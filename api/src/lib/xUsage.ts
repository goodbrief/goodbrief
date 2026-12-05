import { feedTitleSql } from "./mcpFeedProjection.js";
import { randomUUID } from "node:crypto";
import { query, queryOne, queryRows } from "./db.js";

export type XOperation = "news_search" | "news_lookup" | "posts_lookup" | "timeline" | "user_lookup" | "following_import" | "key_test_news";
export type XUsageContext = { userId: string; feedId?: string; operation: XOperation; lease?: XLease };
type Counts = { news: number; posts: number; users: number; media: number };
export type XLease = { renew: () => Promise<void>; owner: { userId: string; workKey: string; token: string } };

/** Fence the actual write, not just an earlier JS check. The shared row lock
 * prevents an expired worker's replacement from racing a write already begun. */
export function xWorkFence(lease: XLease, params: unknown[]): string {
  if (!lease?.owner) throw new Error("An X work lease is required for this write");
  const start = params.length;
  params.push(lease.owner.userId, lease.owner.workKey, lease.owner.token);
  return `EXISTS(SELECT 1 FROM x_api_work WHERE user_id=$${start+1} AND work_key=$${start+2} AND token=$${start+3} AND expires_at>now() FOR SHARE)`;
}

/** Counts observed returned objects, not invoice units. No bodies, provider IDs, handles,
 * queries, tokens or URLs are retained. X's own daily dedup is not measurable here. */
export function xObjectCounts(operation: XOperation, body: { data?: Record<string, unknown> | Record<string, unknown>[]; includes?: Record<string, Record<string, unknown>[]> }): Counts {
  const data = Array.isArray(body?.data) ? body.data : body?.data ? [body.data] : [];
  const count = (items: Record<string, unknown>[], key: string) => new Set(items.map(x => x?.[key]).filter(Boolean)).size;
  const news = ["news_search", "news_lookup", "key_test_news"].includes(operation);
  const users = ["user_lookup", "following_import"].includes(operation);
  return {
    news: news ? count(data, "id") : 0,
    posts: count([...(news || users ? [] : data), ...(body?.includes?.tweets || [])], "id"),
    users: count([...(users ? data : []), ...(body?.includes?.users || [])], "id"),
    media: count(body?.includes?.media || [], "media_key"),
  };
}

async function usage(context: XUsageContext, counts: Partial<Counts> & { requests?: number; failures?: number; new_articles?: number; updated_articles?: number; unchanged_articles?: number }) {
  const { userId, feedId, operation } = context;
  const result = await query(`INSERT INTO x_api_usage_daily(user_id,source_key,feed_id,day,operation,requests,failures,news,posts,users,media,new_articles,updated_articles,unchanged_articles)
    SELECT $1,$2,$3,(now() AT TIME ZONE 'UTC')::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13
    WHERE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM feeds WHERE id=$3::uuid AND user_id=$1)
    ON CONFLICT(user_id,source_key,day,operation) DO UPDATE SET
    requests=x_api_usage_daily.requests+EXCLUDED.requests,failures=x_api_usage_daily.failures+EXCLUDED.failures,
    news=x_api_usage_daily.news+EXCLUDED.news,posts=x_api_usage_daily.posts+EXCLUDED.posts,
    users=x_api_usage_daily.users+EXCLUDED.users,media=x_api_usage_daily.media+EXCLUDED.media,
    new_articles=x_api_usage_daily.new_articles+EXCLUDED.new_articles,updated_articles=x_api_usage_daily.updated_articles+EXCLUDED.updated_articles,
    unchanged_articles=x_api_usage_daily.unchanged_articles+EXCLUDED.unchanged_articles`,
    [userId, feedId || "account", feedId || null, operation, counts.requests || 0, counts.failures || 0,
      counts.news || 0, counts.posts || 0, counts.users || 0, counts.media || 0, counts.new_articles || 0, counts.updated_articles || 0, counts.unchanged_articles || 0]);
  if (!result.rowCount) throw new Error("X source is unavailable; no further paid requests were made.");
}

export async function xFetch(url: string, bearer: string, context: XUsageContext, signal?: AbortSignal): Promise<Response> {
  const target = new URL(url);
  if (target.origin !== "https://api.x.com" || target.username || target.password || !target.pathname.startsWith("/2/")) throw new Error("Unsupported X data endpoint");
  await context.lease?.renew();
  // Fail before spending if usage storage is unavailable (e.g. migration missing).
  await usage(context, { requests: 1 });
  let response: Response;
  try {
    response = await fetch(url, { redirect: "error", headers: { Authorization: `Bearer ${bearer}` }, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000) });
  } catch {
    await usage(context, { failures: 1 });
    throw new Error("X API request did not complete; check X availability and try later.");
  }
  const body = await response.clone().json().catch(() => null);
  await usage(context, { ...xObjectCounts(context.operation, body), failures: response.ok ? 0 : 1 });
  await context.lease?.renew();
  return response;
}

export async function recordXNewsOutcome(context: XUsageContext, counts: { new_articles: number; updated_articles: number; unchanged_articles: number }) {
  await usage(context, counts);
}

/** Short renewable lease; never holds a database connection during an HTTP call.
 * Stale owners cannot release/renew another worker's lease. A crash expires in 2m. */
export async function withXWork<T>(userId: string, workKey: string, work: (lease: XLease) => Promise<T>): Promise<T | null> {
  const token = randomUUID();
  const acquired = await queryOne(`INSERT INTO x_api_work(user_id,work_key,token,expires_at) VALUES($1,$2,$3,now()+interval '2 minutes')
    ON CONFLICT(user_id,work_key) DO UPDATE SET token=EXCLUDED.token,expires_at=EXCLUDED.expires_at
    WHERE x_api_work.expires_at<=now() RETURNING token`, [userId, workKey, token]);
  if (!acquired) return null;
  const lease: XLease = { owner: { userId, workKey, token }, renew: async () => {
    const renewed = await query(`UPDATE x_api_work SET expires_at=now()+interval '2 minutes'
      WHERE user_id=$1 AND work_key=$2 AND token=$3 AND expires_at>now()`, [userId, workKey, token]);
    if (!renewed.rowCount) throw new Error("X work lease expired; no further requests were made.");
  } };
  try { return await work(lease); }
  finally { await query(`DELETE FROM x_api_work WHERE user_id=$1 AND work_key=$2 AND token=$3`, [userId, workKey, token]); }
}

export async function readXUsage(userId: string, days = 30, feedId?: string, read = queryRows) {
  if (![7, 30, 90].includes(days)) throw new Error("Choose 7, 30 or 90 days.");
  const rows = await read(`SELECT u.source_key,u.feed_id,${feedTitleSql} AS title,u.operation,
    sum(u.requests)::int AS requests,sum(u.failures)::int AS failures,sum(u.news)::int AS news,
    sum(u.posts)::int AS posts,sum(u.users)::int AS users,sum(u.media)::int AS media,
    sum(u.new_articles)::int AS new_articles,sum(u.updated_articles)::int AS updated_articles,
    sum(u.unchanged_articles)::int AS unchanged_articles
    FROM x_api_usage_daily u LEFT JOIN feeds f ON f.id=u.feed_id AND f.user_id=u.user_id
    WHERE u.user_id=$1 AND u.day>=(now() AT TIME ZONE 'UTC')::date-($2::int-1)
    AND ($3::uuid IS NULL OR u.feed_id=$3::uuid)
    GROUP BY u.source_key,u.feed_id,${feedTitleSql},u.operation ORDER BY title NULLS LAST,u.operation`, [userId, days, feedId || null]);
  return { days, rows, accounting: "Observed objects returned, including repeat reads; not unique billable units or an invoice. Requests are started attempts, not proof X received them. UTC days. No historical backfill." };
}
