import { backupApiEnabled } from "../lib/cloudResources.js";
import { clientAddress } from "../lib/apiIngress.js";
import { defaultTickers as DEFAULT_SYMBOLS } from "../adapters/registry.js";
import { Hono } from "hono";
import { requireAuth, requireAdmin, requireScheduler } from "../middleware/auth.js";
import { query, queryRows } from "../lib/db.js";
import { getAuth } from "../lib/firebase.js";
import { backupUsers } from "../lib/backupUsers.js";
import { fetchMarketQuote, validateMarketFuture, type MarketTimeframe } from "../lib/marketQuotes.js";
import { MARKET_SYMBOL, marketOffHoursError, type MarketOffHoursSettings } from "../lib/marketSettings.js";
import { logError } from "../lib/errorLogger.js";
import { llmCapStatus } from "../lib/llmUsage.js";
import { deleteUserAccount, deletionAuditId } from "../lib/userDeletion.js";
import { signupRequestMail } from "../lib/signupMail.js";
import { APPROVAL_WINDOW_SQL } from "../lib/signupDecision.js";
import { rejectExpiredSignups } from "../lib/rejectedSignup.js";
import { adminHealthSnapshot } from '../lib/adminHealthReport.js';
import { adminIncidentState } from '../lib/adminIncidentState.js';
import {NOTIFICATION_BACKLOG_SQL} from '../lib/notificationHealth.js';
import {queryOne as boundedOne} from '../lib/boundedReadDb.js';

export const adminRoutes = new Hono();
adminRoutes.get('/housekeeping-report',requireAuth,requireAdmin,async c=>{c.header('Cache-Control','no-store');return c.json(await adminHealthSnapshot());});
adminRoutes.get('/incidents',requireAuth,requireAdmin,async c=>{
  c.header('Cache-Control','no-store');
  return c.json({incidents:await adminIncidentState(),notification_backlog:await boundedOne(NOTIFICATION_BACKLOG_SQL),window_hours:72});
});

// The dashboard can approve an exact verified email when signup mail is unavailable.
adminRoutes.post("/approve-signup", requireAuth, requireAdmin, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (typeof body?.email !== "string" || !body.email.trim() || body.email.length > 254) {
    return c.json({ error: "Enter the signup email address." }, 400);
  }
  try {
    if (await signupRequestMail()) return c.json({ error: "Use the approval email for this installation." }, 409);
    const user = await getAuth().getUserByEmail(body.email.trim());
    if (user.emailVerified !== true || !user.email || user.disabled) {
      return c.json({ error: "Approval requires an enabled account with a verified email." }, 409);
    }
    const { rows } = await query(
      `UPDATE profiles SET approved = true, approval_token_digest = NULL, approval_expires_at = NULL,
         approval_mail_attempt = NULL, approval_mail_retry_at = NULL
       WHERE user_id = $1 AND approved = false AND ${APPROVAL_WINDOW_SQL}
       RETURNING user_id, display_name`, [user.uid],
    );
    if (!rows.length) return c.json({ error: "This signup is no longer pending or has expired." }, 409);
    await logError({ source: "auth", functionName: "audit-approve-signup", level: "info",
      message: "Administrator approved a signup", details: { audit_id: deletionAuditId(user.uid), actor: deletionAuditId(c.get("userId")) } });
    const { sendApprovalConfirmation } = await import("./auth.js");
    await sendApprovalConfirmation(rows[0].user_id, rows[0].display_name);
    return c.json({ approved: true });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "auth/invalid-email") return c.json({ error: "Enter a valid signup email address." }, 400);
    if (code === "auth/user-not-found") return c.json({ error: "Signup account not found." }, 404);
    return c.json({ error: "Could not check the signup or mail configuration." }, 503);
  }
});

// Destructive maintenance: Scheduler OIDC only, never a shared cron bearer.
adminRoutes.post("/expire-signups", requireScheduler, async (c) => {
  const result=await rejectExpiredSignups();
  return c.json(result,result.failed ? 503 : 200);
});

// --- Market data ---

type Timeframe = MarketTimeframe;


adminRoutes.post("/market-data", requireAuth, async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const symbols: ({ symbol: string; label: string; type: string } & MarketOffHoursSettings)[] =
      body?.symbols ?? DEFAULT_SYMBOLS;
    if (!Array.isArray(symbols) || symbols.length > 50 || symbols.some(s =>
      !s || typeof s.symbol !== "string" || !MARKET_SYMBOL.test(s.symbol) ||
      typeof s.label !== "string" || s.label.length > 120 ||
      typeof s.type !== "string" || s.type.length > 30 || marketOffHoursError(s, s.symbol))) {
      return c.json({ error: "Invalid market watchlist (maximum 50 symbols)" }, 400);
    }
    const tf: Timeframe = (["1d", "1w", "ytd", "5y"] as Timeframe[]).includes(body?.timeframe)
      ? body.timeframe : "ytd";
    const quotes = new Array(symbols.length);
    let cursor = 0;
    // Bound upstream concurrency, including each symbol's optional second read.
    await Promise.all(Array.from({ length: Math.min(6, symbols.length) }, async () => {
      while (cursor < symbols.length) {
        const i = cursor++;
        const s = symbols[i];
        try {
          quotes[i] = { ...s, ...await fetchMarketQuote(s.symbol, tf, {
            offHoursMode: s.offHoursMode, futuresSymbol: s.futuresSymbol,
          }) };
        } catch {
          quotes[i] = { ...s, price: null, change: null, minChange: null,
            maxChange: null, currency: "USD", error: true };
        }
      }
    }));
    c.header("Cache-Control", "private, no-store");
    return c.json({ quotes });
  } catch {
    return c.json({ error: "Market data unavailable" }, 500);
  }
});

adminRoutes.post("/market-data/validate-future", requireAuth, async (c) => {
  c.header("Cache-Control", "private, no-store");
  const body = await c.req.json().catch(() => null);
  if (typeof body?.symbol !== "string" || !MARKET_SYMBOL.test(body.symbol)) {
    return c.json({ error: "Enter a valid Yahoo Finance futures symbol, such as ES=F." }, 400);
  }
  try {
    const future = await validateMarketFuture(body.symbol);
    return future ? c.json(future) : c.json({ error: "This symbol is not a futures instrument on Yahoo Finance." }, 400);
  } catch {
    return c.json({ error: "Could not check this futures symbol. Try again before saving." }, 503);
  }
});

// --- Error logs (admin only) ---

adminRoutes.get("/error-logs", requireAuth, requireAdmin, async (c) => {
  try {
    const action = c.req.query("action") || "list_logs";
    const limit = parseInt(c.req.query("limit") || "200", 10);
    const source = c.req.query("source");
    const level = c.req.query("level");
    const sinceInput = c.req.query("since");
    if (sinceInput !== undefined && sinceInput !== "all" && (!/^\d{4}-\d{2}-\d{2}T/.test(sinceInput) || !Number.isFinite(Date.parse(sinceInput)))) {
      return c.json({ error: "since must be an ISO timestamp or all" }, 400);
    }
    const since = !sinceInput || sinceInput === "all" ? null : new Date(sinceInput).toISOString();
    const criticalOnly = c.req.query("critical") === "true";
    const includeDiagnostics = c.req.query("include_diagnostics") === "true";
    const includeManaged=c.req.query('include_managed')==='true';

    if (action === "list_logs") {
      let sql = `SELECT * FROM error_logs`;
      const conditions: string[] = [];
      const params: unknown[] = [];
      let paramIdx = 1;
      const logId=c.req.query('log_id');
      if(logId){
        if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(logId))return c.json({error:'Invalid log ID'},400);
        conditions.push(`id=$${paramIdx++}`);params.push(logId);
      }

      if (source) {
        if (source === "api") {
          conditions.push(`source IN ('api', 'edge_function')`);
        } else {
          conditions.push(`source = $${paramIdx++}`);
          params.push(source);
        }
      }
      if (level) {
        if (level === "warn" || level === "warning") {
          conditions.push(`level IN ('warn', 'warning')`);
        } else {
          conditions.push(`level = $${paramIdx++}`);
          params.push(level);
        }
      }
      if (since) {
        conditions.push(`created_at >= $${paramIdx++}`);
        params.push(since);
      }
      if (criticalOnly) {
        conditions.push(`is_critical = true`);
      }
      if (!includeDiagnostics) {
        conditions.push(`function_name IS DISTINCT FROM 'pwa-diagnostics'`);
      }
      if(!includeManaged)conditions.push(`coalesce(details->>'managed_source','false') <> 'true'`);

      if (conditions.length > 0) {
        sql += ` WHERE ` + conditions.join(" AND ");
      }
      sql += ` ORDER BY created_at DESC LIMIT $${paramIdx}`;
      params.push(limit);

      const logs = await queryRows(sql, params);
      return c.json({ logs });
    }

    if (action === "stats") {
      const statsSince = sinceInput === undefined
        ? new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString() : since;
      const stats = await queryRows(
        `SELECT CASE WHEN source = 'edge_function' THEN 'api' ELSE source END AS source,
                CASE WHEN level = 'warn' THEN 'warning' ELSE level END AS level,
                is_critical, count(*)::int AS count
         FROM error_logs
         WHERE ($1::timestamptz IS NULL OR created_at >= $1)
           AND ($2::boolean OR function_name IS DISTINCT FROM 'pwa-diagnostics')
           AND ($3::boolean OR coalesce(details->>'managed_source','false') <> 'true')
         GROUP BY 1, 2, 3`,
        [statsSince, includeDiagnostics,includeManaged],
      );

      const counts: Record<string, Record<string, number>> = {};
      let criticalCount = 0;
      for (const row of stats) {
        const src = row.source === "edge_function" ? "api" : row.source;
        if (!counts[src]) counts[src] = {};
        const normalizedLevel = row.level === "warn" ? "warning" : row.level;
        counts[src][normalizedLevel] = (counts[src][normalizedLevel] || 0) + Number(row.count);
        if (row.is_critical) criticalCount += Number(row.count);
      }

      const [userRes, feedRes, articleRes] = await Promise.all([
        query(`SELECT COUNT(*) as count FROM profiles`),
        query(`SELECT COUNT(*) as count FROM feeds`),
        query(`SELECT COUNT(*) as count FROM articles`),
      ]);

      return c.json({
        errorStats: counts,
        since: statsSince,
        criticalCount,
        userCount: parseInt(userRes.rows[0].count),
        feedCount: parseInt(feedRes.rows[0].count),
        articleCount: parseInt(articleRes.rows[0].count),
      });
    }

    if (action === "list_users") {
      // List all Firebase Auth users
      const listResult = await getAuth().listUsers(500);
      const authUsers = listResult.users;
      const userIds = authUsers.map((u) => u.uid);

      if (userIds.length === 0) return c.json({ users: [] });

      const placeholders = userIds.map((_, i) => `$${i + 1}`).join(",");

      const [feeds, articles, profiles, roles] = await Promise.all([
        queryRows(
          `SELECT user_id, COUNT(*) as cnt FROM feeds WHERE user_id IN (${placeholders}) GROUP BY user_id`,
          userIds,
        ),
        queryRows(
          `SELECT user_id, COUNT(*) as cnt, MAX(published_at) as last_published FROM articles WHERE user_id IN (${placeholders}) GROUP BY user_id`,
          userIds,
        ),
        queryRows(
          `SELECT user_id, display_name, created_at, approved FROM profiles WHERE user_id IN (${placeholders})`,
          userIds,
        ),
        queryRows(
          `SELECT user_id, role FROM user_roles WHERE user_id IN (${placeholders})`,
          userIds,
        ),
      ]);

      const feedMap = Object.fromEntries(feeds.map((r) => [r.user_id, parseInt(r.cnt)]));
      const articleMap = Object.fromEntries(articles.map((r) => [r.user_id, { count: parseInt(r.cnt), last: r.last_published }]));
      const profileMap = Object.fromEntries(profiles.map((r) => [r.user_id, r]));
      const roleMap: Record<string, string[]> = {};
      for (const r of roles) {
        if (!roleMap[r.user_id]) roleMap[r.user_id] = [];
        roleMap[r.user_id].push(r.role);
      }

      const users = authUsers.map((u) => ({
        id: u.uid,
        email: u.email,
        created_at: u.metadata.creationTime,
        last_sign_in_at: u.metadata.lastSignInTime,
        display_name: profileMap[u.uid]?.display_name ?? null,
        feed_count: feedMap[u.uid] ?? 0,
        article_count: articleMap[u.uid]?.count ?? 0,
        last_activity: articleMap[u.uid]?.last ?? null,
        roles: roleMap[u.uid] ?? [],
        banned: u.disabled,
        approved: profileMap[u.uid]?.approved === true,
        approval_status: u.disabled ? "disabled" : profileMap[u.uid]?.approved === true ? "approved" : "pending",
      }));

      users.sort((a, b) => {
        const aTime = a.last_sign_in_at
          ? new Date(a.last_sign_in_at).getTime()
          : 0;
        const bTime = b.last_sign_in_at
          ? new Date(b.last_sign_in_at).getTime()
          : 0;
        return bTime - aTime;
      });

      // An unreadable mount is an operational error, never permission to switch modes.
      let manualApproval = false;
      try { manualApproval = !await signupRequestMail(); }
      catch { console.error("Could not check RESEND_API_KEY for manual signup approval."); }
      return c.json(manualApproval ? { users, manual_approval: true } : { users });
    }

    return c.json({ error: "Unknown action" }, 400);
  } catch (err: unknown) {
    console.error("admin-error-logs error:", err);
    return c.json({ error: (err as Error).message }, 500);
  }
});

// --- LLM token usage (measurement + cost caps) ---
adminRoutes.get("/llm-usage", requireAuth, requireAdmin, async (c) => {
  try {
    const days = Math.min(Math.max(parseInt(c.req.query("days") || "30", 10) || 30, 1), 365);
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const num = (v: unknown) => Number(v) || 0;

    const [daily, byFeature, byUser, caps] = await Promise.all([
      queryRows(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day,
                coalesce(sum(total_tokens) FILTER (WHERE key_source='global'), 0)::bigint AS global_tokens,
                coalesce(sum(total_tokens) FILTER (WHERE key_source='custom'), 0)::bigint AS custom_tokens
         FROM llm_usage WHERE created_at >= $1 GROUP BY 1 ORDER BY 1`,
        [since],
      ),
      queryRows(
        `SELECT feature,
                coalesce(sum(total_tokens), 0)::bigint AS total_tokens,
                coalesce(sum(total_tokens) FILTER (WHERE key_source='global'), 0)::bigint AS global_tokens,
                count(*)::bigint AS calls
         FROM llm_usage WHERE created_at >= $1 GROUP BY feature ORDER BY total_tokens DESC`,
        [since],
      ),
      queryRows(
        `SELECT t.user_id, p.display_name, t.total_tokens, t.global_tokens
         FROM (SELECT user_id,
                      coalesce(sum(total_tokens), 0)::bigint AS total_tokens,
                      coalesce(sum(total_tokens) FILTER (WHERE key_source='global'), 0)::bigint AS global_tokens
               FROM llm_usage WHERE created_at >= $1 GROUP BY user_id ORDER BY 2 DESC LIMIT 20) t
         LEFT JOIN profiles p ON p.user_id = t.user_id`,
        [since],
      ),
      llmCapStatus(),
    ]);

    return c.json({
      days,
      daily: daily.map((r) => ({ day: r.day, global_tokens: num(r.global_tokens), custom_tokens: num(r.custom_tokens) })),
      byFeature: byFeature.map((r) => ({ feature: r.feature, total_tokens: num(r.total_tokens), global_tokens: num(r.global_tokens), calls: num(r.calls) })),
      byUser: byUser.map((r) => ({ user_id: r.user_id, display_name: r.display_name || "—", total_tokens: num(r.total_tokens), global_tokens: num(r.global_tokens) })),
      caps,
    });
  } catch (err) {
    return c.json({ error: String(err) }, 500);
  }
});

/* ─── Delete a user and all their data (admin/cron only) ───────────────── */

adminRoutes.post("/delete-user", requireScheduler, async (c) => {
  const body = await c.req.json();
  let userId: string | undefined = body.userId;
  const targetEmailArg = typeof body.email === "string" ? body.email : null;
  const clientIp = clientAddress(c, "audit");

  // Allow lookup by email via Firebase Auth
  if (!userId && targetEmailArg) {
    try {
      const fbUser = await getAuth().getUserByEmail(targetEmailArg);
      userId = fbUser.uid;
    } catch {
      return c.json({ error: `No Firebase user found for email: ${targetEmailArg}` }, 404);
    }
  }

  if (!userId) return c.json({ error: "Missing userId or email" }, 400);

  const auditId = deletionAuditId(userId);

  // Keep a privacy-preserving audit trail. Never re-create a row associated
  // with the deleted UID, and do not retain the target email in logs.
  console.log("AUDIT delete-user start", JSON.stringify({ audit_id: auditId, ip: clientIp }));
  await logError({
    source: "api",
    functionName: "audit-delete-user-start",
    level: "warn",
    message: `delete-user invoked (${auditId})`,
    details: { audit_id: auditId, request_ip: clientIp },
  });

  try {
    const results = await deleteUserAccount(userId);
    console.log("AUDIT delete-user complete", JSON.stringify({ audit_id: auditId, results }));
    await logError({
      source: "api",
      functionName: "audit-delete-user-complete",
      level: "warn",
      message: `delete-user completed (${auditId})`,
      details: { audit_id: auditId, results, request_ip: clientIp },
    });
    return c.json({ deleted: userId, results });
  } catch (err: unknown) {
    console.error("AUDIT delete-user failed", JSON.stringify({ audit_id: auditId, error: (err as Error).message }));
    await logError({
      source: "api",
      functionName: "audit-delete-user-failed",
      level: "error",
      message: `delete-user failed (${auditId})`,
      details: { audit_id: auditId, error: (err as Error).message, request_ip: clientIp },
    });
    return c.json({ error: "Account deletion failed before completion" }, 500);
  }
});

/* ─── Migrate admin role from user_roles → Firebase custom claim ──────────── */
// One-off migration: read every user_roles row with role='admin' and write
// `admin:true` as a Firebase custom claim. requireAdmin / db.ts ADMIN_ONLY prefer
// the claim once set. This endpoint requires the configured scheduler identity.
// Idempotent — running again just re-sets the same claim.

adminRoutes.post("/migrate-admin-claims", requireScheduler, async (c) => {
  try {
    const admins = await queryRows(`SELECT user_id FROM user_roles WHERE role = 'admin'`);
    const results: { user_id: string; ok: boolean; error?: string }[] = [];
    for (const { user_id } of admins) {
      try {
        // Merge with existing claims so we don't blow away any other custom claims.
        const existing = await getAuth().getUser(user_id);
        const newClaims = { ...(existing.customClaims || {}), admin: true };
        await getAuth().setCustomUserClaims(user_id, newClaims);
        results.push({ user_id, ok: true });
      } catch (err: unknown) {
        results.push({ user_id, ok: false, error: (err as Error).message });
      }
    }
    await logError({
      source: "api",
      functionName: "audit-migrate-admin-claims",
      level: "warn",
      message: `migrate-admin-claims processed ${admins.length} rows`,
      details: { count: admins.length, results },
    });
    return c.json({ count: admins.length, results });
  } catch (err: unknown) {
    console.error("migrate-admin-claims error:", err);
    await logError("migrate-admin-claims", err);
    return c.json({ error: (err as Error).message }, 500);
  }
});

adminRoutes.post("/backup-users", requireScheduler, async (c) => {
  try {
    if (!backupApiEnabled()) return c.json({ error: "API backups disabled" }, 404);
  } catch (error) {
    return c.json({ error: (error as Error).message }, 500);
  }
  try {
    const result = await backupUsers({
      log: logError,
      requestIp: clientAddress(c, "audit"),
    });
    return c.json(result);
  } catch {
    return c.json({ error: "Backup failed" }, 500);
  }
});

/* ─── Error log read-state (admin only) ──────────────────────────────────── */
// Typed replacements for the AdminErrorDashboard's /api/db error_logs queries
// (unread badge count + mark-as-read). Same gate as GET /error-logs above:
// requireAuth + requireAdmin. Hono matches static paths exactly, so
// /error-logs/unread-count never collides with the existing GET /error-logs.

adminRoutes.get(
  "/error-logs/unread-count",
  requireAuth,
  requireAdmin,
  async (c) => {
    try {
      const result = await query(
        `SELECT COUNT(*)::int AS count
         FROM error_logs
         WHERE level = 'error' AND is_read = false
         AND ($1::boolean OR coalesce(details->>'managed_source','false') <> 'true')`,
        [c.req.query('include_managed')==='true'],
      );
      return c.json({ count: result.rows[0]?.count ?? 0 });
    } catch (err: unknown) {
      console.error("error-logs unread-count error:", err);
      return c.json({ error: "An unexpected error occurred." }, 500);
    }
  },
);

const ERROR_LOG_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

adminRoutes.post(
  "/error-logs/mark-read",
  requireAuth,
  requireAdmin,
  async (c) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const all = body.all === true;
      const ids: string[] = Array.isArray(body.ids)
        ? body.ids.filter(
            (id: unknown): id is string =>
              typeof id === "string" && ERROR_LOG_ID_RE.test(id),
          )
        : [];

      if (!all && ids.length === 0) {
        return c.json({ error: "Provide ids[] or all:true" }, 400);
      }

      // Only flips rows that are currently unread, so `updated` reflects
      // actual state changes and repeat calls stay idempotent. The write is a
      // fixed SET — no client-supplied column names reach the SQL.
      const result = all
        ? await query(
            `UPDATE error_logs SET is_read = true WHERE is_read = false`,
          )
        : await query(
            `UPDATE error_logs SET is_read = true
             WHERE is_read = false AND id = ANY($1::uuid[])`,
            [ids],
          );
      return c.json({ updated: result.rowCount ?? 0 });
    } catch (err: unknown) {
      console.error("error-logs mark-read error:", err);
      return c.json({ error: "An unexpected error occurred." }, 500);
    }
  },
);
