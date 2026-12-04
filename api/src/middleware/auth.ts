import { timingSafeEqual } from "crypto";
import type { DecodedIdToken } from "firebase-admin/auth";
import { OAuth2Client } from "google-auth-library";
import type { Context, Next } from "hono";
import { schedulerServiceAccount } from "../lib/cloudResources.js";
import { getAuth } from "../lib/firebase.js";
import { getSecret } from "../lib/secrets.js";
import { queryOne } from "../lib/db.js";
import { internalRequestOwner } from '../lib/internalUserRequest.js';
import { securityEvidence, securitySessionAllowed, type SecurityEvidence } from '../lib/accountSecurity.js';

export function safeCompare(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Token verification cache — avoids repeated crypto validation for the same JWT.
// Bounded so a revoked-then-cached token is never honored for more than CACHE_MAX_TTL_MS
// (formerly: full JWT exp, ~1h — revocation lag too long after delete-user etc.).
const TOKEN_CACHE_MAX = 500;
const CACHE_MAX_TTL_MS = 5 * 60_000;
const tokenCache = new Map<string, { uid: string; email: string; isAdmin: boolean; approved: true; exp: number; security: SecurityEvidence }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of tokenCache) {
    if (v.exp < now) tokenCache.delete(k);
  }
}, 60_000);

/* ─── OIDC verification (Cloud Scheduler service-account tokens) ──────────── */
// Google publishes rotating signing keys, cached by the SDK. Verify here:
// never forward the presented bearer to a tokeninfo URL or log it.
const EXPECTED_OIDC_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const schedulerTokenVerifier = new OAuth2Client();

export async function verifySchedulerOIDC(token: string): Promise<boolean> {
  try {
    const audience = process.env.CLOUD_RUN_API_URL;
    const project = process.env.GCP_PROJECT;
    if (!audience || !project || token.length > 8192
      || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) return false;
    const expectedEmail = schedulerServiceAccount(project);
    const ticket = await schedulerTokenVerifier.verifyIdToken({ idToken: token, audience });
    const info = ticket.getPayload();
    if (!info) return false;
    return (
      info.email === expectedEmail &&
      info.email_verified === true &&
      info.aud === audience &&
      EXPECTED_OIDC_ISSUERS.has(info.iss) &&
      typeof info.sub === "string" && info.sub.length > 0 &&
      Number.isSafeInteger(info.exp) && info.exp > Math.floor(Date.now() / 1000)
    );
  } catch {
    return false;
  }
}

// Extend Hono's context variables
declare module "hono" {
  interface ContextVariableMap {
    userId: string;
    userEmail: string;
    // Set only by requireAuth after Firebase session and MFA verification.
    verifiedSessionOwner?: string;
    isCron: boolean;
    isAdmin: boolean;
  }
}

/**
 * Authenticate via Firebase ID token.
 * Sets userId and userEmail on the context.
 */
export async function requireAuth(c: Context, next: Next): Promise<Response | void> {
  const internalOwner = internalRequestOwner(c.req.raw);
  if (internalOwner) {
    c.set('userId', internalOwner);
    c.set('userEmail', '');
    c.set('isCron', false);
    c.set('isAdmin', false);
    return next();
  }
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }

  const token = authHeader.slice(7);

  // Check the operator/internal bearer. Cloud Scheduler uses OIDC below.
  const cronSecret = await getSecret("CRON_SECRET");
  if (cronSecret && safeCompare(token, cronSecret)) {
    c.set("userId", "");
    c.set("userEmail", "");
    c.set("isCron", true);
    c.set("isAdmin", false);
    return next();
  }

  // Try cached token first
  const cached = tokenCache.get(token);
  if (cached && cached.exp > Date.now()) {
    if (!await securitySessionAllowed(cached.uid, cached.security)) {
      return c.json({ error: "Additional verification required", code: "MFA_REQUIRED" }, 403);
    }
    c.set("verifiedSessionOwner", cached.uid);
    c.set("userId", cached.uid);
    c.set("userEmail", cached.email);
    c.set("isCron", false);
    c.set("isAdmin", cached.isAdmin);
    return next();
  }

  // Try Firebase ID token (normal user auth). checkRevoked:true round-trips Firebase
  // to honor session revocation (e.g. after delete-user) — combined with the bounded
  // cache TTL it bounds revocation lag to ~5 min instead of ~1 h.
  let decoded: DecodedIdToken | null = null;
  try { decoded = await getAuth().verifyIdToken(token, true); }
  catch { /* Only a verification failure can fall through to Scheduler OIDC. */ }
  if (decoded) {
    // Reject unverified emails — signup flow expects verification before backend access.
    if (decoded.email_verified !== true) {
      return c.json({ error: "Email not verified" }, 403);
    }

    // Approval is a server-side authorization boundary, not merely a frontend
    // screen. Only cache tokens after this check succeeds; pending/denied users
    // therefore cannot use a Firebase token to call protected APIs directly.
    const profile = await queryOne(
      `SELECT approved FROM profiles WHERE user_id = $1`,
      [decoded.uid],
    );
    if (profile?.approved !== true) {
      return c.json({ error: "GoodBrief account approval required" }, 403);
    }
    const evidence = securityEvidence(decoded);
    if (!await securitySessionAllowed(decoded.uid, evidence)) {
      return c.json({ error: "Additional verification required", code: "MFA_REQUIRED" }, 403);
    }
    if (tokenCache.size >= TOKEN_CACHE_MAX) {
      const oldest = tokenCache.keys().next().value!;
      tokenCache.delete(oldest);
    }
    const cacheExp = Math.min(
      (decoded.exp * 1000) - 60_000,        // JWT exp minus 1 min
      Date.now() + CACHE_MAX_TTL_MS,        // or 5 min — whichever is sooner
    );
    // Firebase custom claim `admin: true` (set via setCustomUserClaims) supersedes
    // the user_roles table lookup. requireAdmin and db.ts ADMIN_ONLY both check c.isAdmin
    // first, with a transitional fallback to the DB row.
    const isAdminClaim = (decoded).admin === true;
    tokenCache.set(token, {
      uid: decoded.uid,
      email: decoded.email || "",
      isAdmin: isAdminClaim,
      approved: true,
      security: evidence,
      exp: cacheExp,
    });
    c.set("verifiedSessionOwner", decoded.uid);
    c.set("userId", decoded.uid);
    c.set("userEmail", decoded.email || "");
    c.set("isCron", false);
    c.set("isAdmin", isAdminClaim);
    return next();
  }

  // Check OIDC token from Cloud Scheduler service account
  if (await verifySchedulerOIDC(token)) {
    c.set("userId", "");
    c.set("userEmail", "");
    c.set("isCron", true);
    c.set("isAdmin", false);
    return next();
  }

  return c.json({ error: "Invalid or expired token" }, 401);
}

/**
 * Authenticate a Firebase user but ALLOW unverified emails. ONLY for the
 * signup/approval endpoints (POST /api/auth/profile, GET /api/auth/
 * approval-status): these run before email verification, so the strict
 * requireAuth (which 403s email_verified=false) would block profile creation
 * and the approval gate entirely — the user would never get a profile row, no
 * approval email would be sent, and the frontend would fail-open them in.
 * No cron/OIDC paths — these are user-only endpoints.
 */
export async function requireAuthUnverified(c: Context, next: Next): Promise<Response | void> {
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return c.json({ error: "Missing or invalid Authorization header" }, 401);
  }
  const token = authHeader.slice(7);
  try {
    const decoded = await getAuth().verifyIdToken(token, true);
    c.set("userId", decoded.uid);
    c.set("userEmail", decoded.email || "");
    c.set("isCron", false);
    c.set("isAdmin", (decoded).admin === true);
    return next();
  } catch {
    return c.json({ error: "Invalid or expired token" }, 401);
  }
}

/**
 * Require Cloud Scheduler OIDC ONLY — no CRON_SECRET.
 * For destructive admin endpoints (delete-user, backup-users,
 * migrate-admin-claims): a leaked/short CRON_SECRET must not be able to wipe a
 * user or export the Firebase auth list. These run via Cloud Scheduler jobs
 * (which use the configured Scheduler service account); ad-hoc runs need a transient
 * Scheduler job, not a curl with the bearer. (Audit 2026-06-12, L3.)
 */
export async function requireScheduler(c: Context, next: Next): Promise<Response | void> {
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return c.json({ error: "Missing Authorization header" }, 401);
  }
  if (await verifySchedulerOIDC(authHeader.slice(7))) {
    c.set("userId", "");
    c.set("userEmail", "");
    c.set("isCron", true);
    c.set("isAdmin", false);
    return next();
  }
  return c.json({ error: "Unauthorized" }, 401);
}

/**
 * Require cron/service authentication only.
 * Accepts either:
 * 1. Bearer CRON_SECRET (manual/internal calls)
 * 2. OIDC token from Cloud Scheduler (service account JWT)
 */
export async function requireCron(c: Context, next: Next): Promise<Response | void> {
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return c.json({ error: "Missing Authorization header" }, 401);
  }

  const token = authHeader.slice(7);

  // Check CRON_SECRET first, then Scheduler OIDC.
  const cronSecret = await getSecret("CRON_SECRET");
  if (cronSecret && safeCompare(token, cronSecret)) {
    c.set("userId", "");
    c.set("userEmail", "");
    c.set("isCron", true);
    c.set("isAdmin", false);
    return next();
  }

  // Check if it's an OIDC token from Cloud Scheduler
  if (await verifySchedulerOIDC(token)) {
    c.set("userId", "");
    c.set("userEmail", "");
    c.set("isCron", true);
    c.set("isAdmin", false);
    return next();
  }

  return c.json({ error: "Unauthorized" }, 401);
}

/**
 * Require admin role (must be used after requireAuth).
 * Prefers the Firebase `admin:true` custom claim (set via /api/admin/migrate-admin-claims
 * or future grant flow); falls back to the user_roles DB row during the migration window.
 */
export async function requireAdmin(c: Context, next: Next): Promise<Response | void> {
  // Even an administrator's MCP connection is strictly a user connection.
  if (internalRequestOwner(c.req.raw)) return c.json({ error: 'Forbidden' }, 403);
  if (c.get("isAdmin")) return next();

  const userId = c.get("userId");
  if (!userId) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const row = await queryOne(
    `SELECT 1 FROM user_roles WHERE user_id = $1 AND role = 'admin'`,
    [userId],
  );

  if (!row) {
    return c.json({ error: "Forbidden: admin role required" }, 403);
  }

  c.set("isAdmin", true);
  return next();
}
