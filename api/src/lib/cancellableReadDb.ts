import type { QueryResultRow } from "pg";
import pg from "pg";
import { getPool } from "./db.js";
import { acquireBoundedClient, ReadAbortedError, ReadBudgetError } from "./boundedReadDb.js";

export type ReadStageTimings = {
  acquire_ms: number; begin_ms: number; setup_ms: number; sql_ms: number;
  commit_ms: number; rollback_ms: number; total_ms: number;
  pool_total_start: number | null; pool_idle_start: number | null; pool_waiting_start: number | null;
  pool_total_end: number | null; pool_idle_end: number | null; pool_waiting_end: number | null;
};
type SQLStage = "begin_ms" | "setup_ms" | "sql_ms" | "commit_ms" | "rollback_ms";

/** Search-only opt-in. Abort the real PostgreSQL query, not just its awaiter.
 * pg's pinned cancel transport uses the existing connection's cancellation key,
 * never a user-supplied PID or a SQL/admin permission. Always discard an aborted
 * lease: a late cancellation packet must never hit a different pooled request.
 * The server-side deadline remains a backstop if the connection disappears. */
export async function cancellableReadRows<T = QueryResultRow>(sql: string, params: unknown[], signal: AbortSignal,
  observe?: (timings: Readonly<ReadStageTimings>) => void): Promise<T[]> {
  const started = performance.now();
  const pool = getPool();
  const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  const timings: ReadStageTimings = {
    acquire_ms: 0, begin_ms: 0, setup_ms: 0, sql_ms: 0, commit_ms: 0, rollback_ms: 0, total_ms: 0,
    pool_total_start: count(pool.totalCount), pool_idle_start: count(pool.idleCount), pool_waiting_start: count(pool.waitingCount),
    pool_total_end: null, pool_idle_end: null, pool_waiting_end: null,
  };
  const publish = () => {
    timings.total_ms = performance.now() - started;
    timings.pool_total_end = count(pool.totalCount); timings.pool_idle_end = count(pool.idleCount); timings.pool_waiting_end = count(pool.waitingCount);
    // Metrics are best effort, numeric only and cannot change the read outcome.
    const rounded = Object.fromEntries(Object.entries(timings).map(([key, value]) => [key, value === null ? null : Math.round(value * 10) / 10])) as ReadStageTimings;
    try { observe?.(Object.freeze(rounded)); } catch { /* never mask read/cancellation */ }
  };
  let client: pg.PoolClient;
  const acquireStarted = performance.now();
  try { client = await acquireBoundedClient(signal); }
  catch (error) { timings.acquire_ms = performance.now() - acquireStarted; publish(); throw error; }
  timings.acquire_ms = performance.now() - acquireStarted;
  let active: pg.Query | undefined;
  let released = false;
  let discard = false;
  const abort = () => {
    if (released) return;
    if (active) {
      const canceller = new pg.Client(getPool().options) as pg.Client & {
        connection: import("node:events").EventEmitter & { stream: import("node:stream").Duplex };
        cancel(client: pg.PoolClient, query: pg.Query): void;
      };
      // pg8's cancel connection is not an authenticated Client.connect session.
      // Bound and close its own transport even if the cancel endpoint stalls.
      const transport = canceller.connection;
      const close = () => transport?.stream?.destroy();
      const timer = setTimeout(close, 1500);
      timer.unref();
      // cancel() bypasses Client.connect(), including its normal connection
      // error forwarding. Handle the transport itself, not just Client.error.
      transport.once("end", () => clearTimeout(timer));
      transport.on("error", () => { clearTimeout(timer); close(); });
      canceller.once("end", () => clearTimeout(timer));
      canceller.on("error", () => { clearTimeout(timer); close(); });
      try { canceller.cancel(client, active); }
      catch { clearTimeout(timer); close(); }
    }
    released = true;
    client.release(true);
  };
  const run = (stage: SQLStage, text: string, values: unknown[] = []) => {
    const stageStarted = performance.now();
    return new Promise<pg.QueryResult>((resolve, reject) => {
      if (signal.aborted) { reject(new ReadAbortedError()); return; }
      const pending = new pg.Query(text, values, (error, result) => {
        if (active === pending) active = undefined;
        if (error) reject(error); else resolve(result);
      });
      active = pending;
      client.query(pending);
    }).finally(() => { timings[stage] += performance.now() - stageStarted; });
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) { abort(); throw new ReadAbortedError(); }
    await run("begin_ms", "BEGIN READ ONLY");
    await run("setup_ms", "SET LOCAL statement_timeout='12000ms'");
    const result = await run("sql_ms", sql, params);
    await run("commit_ms", "COMMIT");
    if (signal.aborted) throw new ReadAbortedError();
    return result.rows as T[];
  } catch (error: unknown) {
    if (signal.aborted) throw new ReadAbortedError();
    try { await run("rollback_ms", "ROLLBACK"); } catch { discard = true; }
    if ((error as { code?: string })?.code === "57014") throw new ReadBudgetError("timeout");
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    if (!released) { released = true; client.release(discard); }
    publish();
  }
}
