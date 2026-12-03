/** Select narrow IDs first; enrich only the requested page.
 * Source-type/category lists start from owned feeds and take at most offset+limit
 * indexed candidates per feed. Global sorting cannot scan unrelated feed history.
 * All supplied SQL fragments are internal; caller values stay parameterized.
 */
export function articleListSql(select: string, conditions: string[], feedConditions: string[], limit: number, offset: number): string {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200 ||
      !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + limit)) throw new Error("Invalid article page");
  const candidates = feedConditions.length
    ? `SELECT picked.id,picked.published_at FROM feeds f CROSS JOIN LATERAL (
        SELECT a.id,a.published_at FROM articles a
        WHERE a.feed_id=f.id AND ${conditions.join(" AND ")}
        ORDER BY a.published_at DESC,a.id DESC LIMIT ${offset + limit}
      ) picked WHERE f.user_id=$1 AND ${feedConditions.join(" AND ")}
      ORDER BY picked.published_at DESC,picked.id DESC LIMIT ${limit} OFFSET ${offset}`
    : `SELECT a.id,a.published_at FROM articles a JOIN feeds f ON f.id=a.feed_id AND f.user_id=$1
       WHERE ${conditions.join(" AND ")}
       ORDER BY a.published_at DESC,a.id DESC LIMIT ${limit} OFFSET ${offset}`;
  return `WITH page AS MATERIALIZED (${candidates})
    SELECT ${select} FROM page JOIN articles a ON a.id=page.id AND a.user_id=$1
    JOIN feeds f ON f.id=a.feed_id AND f.user_id=$1
    ORDER BY page.published_at DESC,page.id DESC`;
}
