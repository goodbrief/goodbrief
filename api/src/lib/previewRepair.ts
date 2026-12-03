/** Exact owner-bound, compare-and-swap write used by the one-off repair job. */
export const APPLY_PREVIEW_REPAIR_SQL =
  "UPDATE articles a SET excerpt=c.after " +
  "FROM jsonb_to_recordset($1::jsonb) AS c(id uuid,user_id text,before text,after text,type text) " +
  "WHERE a.id=c.id AND a.user_id=c.user_id AND a.excerpt IS NOT DISTINCT FROM c.before RETURNING c.type";

/** One-off bulk maintenance only. Keep GIN cleanup outside article transactions.
 * Never disable the search trigger or change the index's global options.
 */
export async function flushPreviewSearchIndex(
  run: (sql: string) => Promise<{ rows: { pages_flushed?: number | string }[] }>,
): Promise<number> {
  await run("BEGIN");
  try {
    await run("SET LOCAL statement_timeout = '45s'");
    const result = await run("SELECT gin_clean_pending_list('public.idx_articles_search_vec'::regclass) AS pages_flushed");
    await run("COMMIT");
    return Number(result.rows[0]?.pages_flushed || 0);
  } catch (error) {
    await run("ROLLBACK");
    throw error;
  }
}

/** A timed-out transaction is rolled back by write() before retrying single rows. */
export async function applyPreviewBatch<T>(
  changes: T[], write: (rows: T[]) => Promise<void>, deferred: (row: T, code: string) => void,
): Promise<void> {
  const boundedFailure = (error: unknown) => {
    const code = (error as { code?: string })?.code;
    return code === "57014" || code === "55P03" ? code : null;
  };
  try { await write(changes); }
  catch (error) {
    if (!boundedFailure(error)) throw error;
    for (const row of changes) {
      try { await write([row]); }
      catch (singleError) {
        const code = boundedFailure(singleError);
        if (!code) throw singleError;
        // Do not let one old record stall the remaining library or retry forever.
        deferred(row, code);
      }
    }
  }
}

const PREVIEW_COLUMNS = "SELECT a.id,a.user_id,a.excerpt,a.content_source,a.created_at::text AS saved_at,f.feed_type,f.feed_subtype " +
  "FROM articles a LEFT JOIN feeds f ON f.id=a.feed_id AND f.user_id=a.user_id ";
// Match idx_articles_mcp_saved exactly. Keep timestamp text (microseconds),
// and enumerate old NULL timestamps in a separate, owner-bound ID phase.
export const READ_PREVIEW_REPAIR_SQL = PREVIEW_COLUMNS +
  "WHERE a.user_id=$1 AND a.created_at IS NOT NULL " +
  "AND ($2::timestamptz IS NULL OR (a.created_at,a.id)<($2::timestamptz,$3::uuid)) " +
  "ORDER BY a.created_at DESC NULLS LAST,a.id DESC LIMIT 500";
export const READ_NULL_PREVIEW_REPAIR_SQL = PREVIEW_COLUMNS +
  "WHERE a.user_id=$1 AND a.created_at IS NULL AND ($2::uuid IS NULL OR a.id<$2::uuid) ORDER BY a.id DESC LIMIT 500";
