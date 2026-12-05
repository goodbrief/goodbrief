import { clientAddress } from "../lib/apiIngress.js";
import { webauthnConfig } from "../lib/publicOrigins.js";
import { randomBytes, randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import type { DecodedIdToken } from "firebase-admin/auth";
import type { PoolClient } from "pg";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import { getAuth } from "../lib/firebase.js";
import { getPool, query, queryOne, queryRows } from "../lib/db.js";
import { isRecentSecurityLogin, securityEvidence, securitySessionAllowed, webauthnUserHandle } from "../lib/accountSecurity.js";

declare module "hono" { interface ContextVariableMap { securityToken: DecodedIdToken; } }

export { webauthnConfig };

export const accountSecurityRoutes = new Hono();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const B64 = /^[A-Za-z0-9_-]+$/;
const ALGORITHMS = [-7, -257]; // ES256 and RS256, available on supported Node/browser runtimes.
const mfaRequired = { error: "Use a registered passkey or authenticator app first", code: "MFA_REQUIRED" };
class StrongProofRequired extends Error {}
const fail = () => new HTTPException(400, { message: "Verification failed or expired. Please start again." });

accountSecurityRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  c.header("Pragma", "no-cache");
  if (c.req.method !== "GET" && !webauthnConfig().origins.includes(c.req.header("Origin") || "")) {
    return c.json({ error: "Invalid request origin" }, 403);
  }
  return bodyLimit({ maxSize: 32 * 1024, onError: (ctx) => ctx.json({ error: "Request too large" }, 413) })(c, next);
});
accountSecurityRoutes.onError((error, c) => {
  if (error instanceof StrongProofRequired) return c.json(mfaRequired, 403);
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  // Do not log exception payloads: WebAuthn responses and custom tokens can
  // appear in upstream errors. A bounded event identifies an operational fault.
  console.error("Account security operation failed");
  return c.json({ error: "Account security is temporarily unavailable. Please try again." }, 503);
});

/** Fresh, revocation-checked user identity, intentionally before the MFA gate.
 * Only status, bound authentication and authorized enrollment completion use it. */
type SecurityNext = () => Promise<Response | void>;
async function verifiedSecurityToken(c: Context): Promise<DecodedIdToken> {
  const header = c.req.header("Authorization") || "";
  if (header.startsWith("Bearer ")) {
    try { return await getAuth().verifyIdToken(header.slice(7), true); }
    catch { /* Keep provider errors private. */ }
  }
  throw new HTTPException(401, { message: "Please sign in again" });
}

async function securityUser(c: Context, next: SecurityNext) {
  const decoded = await verifiedSecurityToken(c);
  if (decoded.email_verified !== true) return c.json({ error: "Email verification required" }, 403);
  const profile = await queryOne(`SELECT approved FROM profiles WHERE user_id = $1`, [decoded.uid]);
  if (profile?.approved !== true) return c.json({ error: "GoodBrief account approval required", code: "APPROVAL_REQUIRED" }, 403);
  c.set("userId", decoded.uid); c.set("userEmail", decoded.email || ""); c.set("securityToken", decoded);
  return next();
}

async function strongUser(c: Context, next: SecurityNext) {
  return securityUser(c, async () => {
    if (!await securitySessionAllowed(c.get("userId"), securityEvidence(c.get("securityToken")))) {
      return c.json(mfaRequired, 403);
    }
    return next();
  });
}

async function recentUser(c: Context, next: SecurityNext) {
  return strongUser(c, async () => {
    if (!isRecentSecurityLogin(c.get("securityToken"))) return c.json({ error: "Please verify your identity again" }, 401);
    return next();
  });
}

// Availability limits supplement the edge WAF; they never establish identity.
const attempts = new Map<string, { minute: number; count: number }>();
let globalMinute = 0, globalCount = 0;
async function challengeLimit(c: Context, next: SecurityNext) {
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== globalMinute) { globalMinute = minute; globalCount = 0; attempts.clear(); }
  const key = c.get("userId") || clientAddress(c, "rate-limit") || "unknown";
  const entry = attempts.get(key) || { minute, count: 0 };
  if (++globalCount > 300 || entry.count >= 20 || (!attempts.has(key) && attempts.size >= 5000)) {
    c.header("Retry-After", "60"); return c.json({ error: "Too many attempts. Try again shortly." }, 429);
  }
  entry.count++; attempts.set(key, entry); return next();
}

async function body(c: Context) {
  const value = await c.req.json().catch(() => null);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  return value;
}

export function validateCredential(value: { type?: string; id?: string; rawId?: string; response?: Record<string, string> }, registration: boolean) {
  if (!value || value.type !== "public-key" || typeof value.id !== "string" || value.id.length > 1400 ||
    !B64.test(value.id) || value.rawId !== value.id || !value.response) throw fail();
  const fields = registration ? ["clientDataJSON", "attestationObject"] : ["clientDataJSON", "authenticatorData", "signature"];
  for (const field of fields) {
    const part = value.response[field];
    if (typeof part !== "string" || !B64.test(part) || part.length > (field === "clientDataJSON" ? 4096 : 24000)) throw fail();
  }
  let clientData: Record<string, unknown>;
  try { clientData = JSON.parse(Buffer.from(value.response.clientDataJSON, "base64url").toString("utf8")); }
  catch { throw fail(); }
  // Disallow embedded/cross-origin ceremonies, including Safari responses that
  // omit topOrigin. Signature/type/challenge/origin/RP/UV are checked below.
  if (clientData.crossOrigin === true || clientData.topOrigin !== undefined) throw fail();
  const handle = value.response.userHandle;
  if (handle != null && (typeof handle !== "string" || handle.length > 128 || !B64.test(handle))) throw fail();
}

async function newChallenge(kind: string, userId: string | null, challenge: string, factorIds: string[] = [], client?: PoolClient) {
  const execute = (sql: string, params?: unknown[]) => client ? client.query(sql, params) : query(sql, params);
  await execute(`DELETE FROM auth_security_challenges WHERE expires_at <= now()`);
  const id = randomUUID();
  const result = await execute(
    `INSERT INTO auth_security_challenges (id, user_id, kind, challenge, factor_ids, expires_at)
     SELECT $1, $2, $3, $4, $5, now() + interval '5 minutes'
     WHERE (SELECT count(*) FROM auth_security_challenges) < 10000 RETURNING id`, [id, userId, kind, challenge, factorIds]);
  if (!result.rowCount) throw new HTTPException(429, { message: "Too many pending verifications. Try again later." });
  return id;
}

async function consumeChallenge(id: unknown, kind: string, userId?: string, client?: PoolClient) {
  if (typeof id !== "string" || !UUID.test(id)) throw fail();
  // DELETE ... RETURNING is a cross-instance, single-use compare-and-consume.
  // Burn even failed verification attempts; never restore a challenge on error.
  const execute = (sql: string, params?: unknown[]) => client ? client.query(sql, params) : query(sql, params);
  const result = await execute(
    `DELETE FROM auth_security_challenges WHERE id = $1 AND kind = $2 AND expires_at > now()
       AND ($3::text IS NULL OR user_id = $3) RETURNING challenge, user_id, factor_ids`, [id, kind, userId || null]);
  const row = result.rows[0] as { challenge: string; user_id: string | null; factor_ids: string[] } | undefined;
  if (!row) throw fail();
  return row;
}

/** Serialize enrollment/removal per account, then recheck the actual proof
 * inside the lock. Otherwise two password-only requests could both pass the
 * initial gate before one of them enables the first factor. */
async function securityTransaction<T>(c: Context, run: (client: PoolClient) => Promise<T>, requireProof = true): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '15s'; SET LOCAL idle_in_transaction_session_timeout = '15s'");
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [c.get("userId")]);
    if (requireProof) {
      // An operator reset can revoke this session while the request waits for
      // the lock. Check revocation and age before treating this as a first factor.
      const decoded = await verifiedSecurityToken(c);
      if (decoded.uid !== c.get("userId") || !isRecentSecurityLogin(decoded)) {
        throw new HTTPException(401, { message: "Please verify your identity again" });
      }
      if (!await securitySessionAllowed(decoded.uid, securityEvidence(decoded), async (sql, params) => (await client.query(sql, params)).rows[0] || null)) {
        throw new StrongProofRequired();
      }
    }
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}

async function invalidatePendingEnrollment(client: PoolClient, userId: string) {
  await client.query(`DELETE FROM auth_security_challenges WHERE user_id = $1`, [userId]);
}

async function passkeyToken(userId: string, id: string) {
  return getAuth().createCustomToken(userId, { goodbrief_passkey: id, goodbrief_passkey_at: Math.floor(Date.now() / 1000) });
}

accountSecurityRoutes.get("/session", securityUser, async (c) => {
  const userId = c.get("userId");
  const state = await queryOne(`SELECT
    EXISTS (SELECT 1 FROM auth_passkeys WHERE user_id = $1) AS passkey_available,
    EXISTS (SELECT 1 FROM auth_totp_factors WHERE user_id = $1) AS totp_available`, [userId]);
  return c.json({ ...state, verification_required: !await securitySessionAllowed(userId, securityEvidence(c.get("securityToken"))) });
});

accountSecurityRoutes.get("/methods", strongUser, async (c) => {
  const userId = c.get("userId");
  const [passkeys, trusted, user, config] = await Promise.all([
    queryRows(`SELECT id, name, created_at, last_used_at FROM auth_passkeys WHERE user_id = $1 ORDER BY created_at`, [userId]),
    queryRows(`SELECT factor_uid FROM auth_totp_factors WHERE user_id = $1`, [userId]),
    getAuth().getUser(userId),
    getAuth().projectConfigManager().getProjectConfig(),
  ]);
  const known = new Set(trusted.map((row) => row.factor_uid));
  const totp = (user.multiFactor?.enrolledFactors || []).filter((factor) => factor.factorId === "totp")
    .map((factor) => ({ uid: factor.uid, name: factor.displayName || "Authenticator app", trusted: known.has(factor.uid) }));
  const totpEnabled = config.multiFactorConfig?.providerConfigs?.some((provider) => provider.state === "ENABLED" && !!provider.totpProviderConfig) === true;
  return c.json({ passkeys, totp, totp_enabled: totpEnabled });
});

accountSecurityRoutes.post("/passkeys/register/options", recentUser, challengeLimit, async (c) => {
  const userId = c.get("userId");
  const keys = await queryRows(`SELECT credential_id, transports FROM auth_passkeys WHERE user_id = $1`, [userId]);
  if (keys.length >= 10) throw new HTTPException(400, { message: "You can register up to ten passkeys." });
  const { generateRegistrationOptions } = await import("@simplewebauthn/server");
  const options = await generateRegistrationOptions({ rpName: "GoodBrief", rpID: webauthnConfig().rpID,
    userID: new Uint8Array(webauthnUserHandle(userId)), userName: c.get("userEmail"),
    attestationType: "none", supportedAlgorithmIDs: ALGORITHMS,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: keys.map((key) => ({ id: key.credential_id, transports: key.transports })), timeout: 60000 });
  return c.json({ id: await newChallenge("register", userId, options.challenge), options });
});

accountSecurityRoutes.post("/passkeys/register/verify", recentUser, challengeLimit, async (c) => {
  const value = await body(c), userId = c.get("userId");
  const challenge = await consumeChallenge(value.id, "register", userId);
  validateCredential(value.credential, true);
  if (typeof value.name !== "string" || !value.name.trim() || value.name.trim().length > 80) throw fail();
  let verification;
  try { const { verifyRegistrationResponse } = await import("@simplewebauthn/server");
    verification = await verifyRegistrationResponse({ response: value.credential as RegistrationResponseJSON,
    expectedChallenge: challenge.challenge, expectedOrigin: webauthnConfig().origins, expectedRPID: webauthnConfig().rpID,
    requireUserPresence: true, requireUserVerification: true, supportedAlgorithmIDs: ALGORITHMS }); }
  catch { throw fail(); }
  if (!verification.verified) throw fail();
  const credential = verification.registrationInfo.credential, id = randomUUID();
  // Prove signing is available before activating protection. A signer outage
  // must not lock a password-only account behind a newly stored passkey.
  // The token stays private until the matching credential has committed.
  const token = await passkeyToken(userId, id);
  await securityTransaction(c, async (client) => {
    const { rows } = await client.query(`SELECT count(*)::int AS count FROM auth_passkeys WHERE user_id = $1`, [userId]);
    if (rows[0].count >= 10) throw fail();
    await client.query(`INSERT INTO auth_passkeys (id, user_id, credential_id, public_key, counter, transports, name)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, userId, credential.id, Buffer.from(credential.publicKey), credential.counter,
      (credential.transports || []).filter((transport) => ["usb", "nfc", "ble", "internal", "hybrid", "smart-card"].includes(transport)), value.name.trim()]);
    // Preserve a native factor used for this authorized enrollment as an
    // alternative when an existing TOTP user adds their first passkey.
    const totpUid = securityEvidence(c.get("securityToken")).totpUid;
    if (totpUid) {
      const user = await getAuth().getUser(userId);
      if (user.multiFactor?.enrolledFactors.some((factor) => factor.factorId === "totp" && factor.uid === totpUid)) {
        await client.query(`INSERT INTO auth_totp_factors (user_id, factor_uid) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, totpUid]);
      }
    }
    await invalidatePendingEnrollment(client, userId);
  });
  return c.json({ token });
});

async function authenticationOptions(c: Context, boundUser: string | null) {
  const keys = boundUser ? await queryRows(`SELECT credential_id, transports FROM auth_passkeys WHERE user_id = $1`, [boundUser]) : [];
  const { generateAuthenticationOptions } = await import("@simplewebauthn/server");
  const options = await generateAuthenticationOptions({ rpID: webauthnConfig().rpID, userVerification: "required", timeout: 60000,
    allowCredentials: keys.map((key) => ({ id: key.credential_id, transports: key.transports })) });
  return c.json({ id: await newChallenge("authenticate", boundUser, options.challenge), options });
}
accountSecurityRoutes.post("/passkeys/authenticate/options", challengeLimit, (c) => authenticationOptions(c, null));
accountSecurityRoutes.post("/passkeys/reauthenticate/options", securityUser, challengeLimit, (c) => authenticationOptions(c, c.get("userId")));

accountSecurityRoutes.post("/passkeys/authenticate/verify", challengeLimit, async (c) => {
  const value = await body(c), challenge = await consumeChallenge(value.id, "authenticate");
  validateCredential(value.credential, false);
  const key = await queryOne(`SELECT id, user_id, credential_id, public_key, counter, transports FROM auth_passkeys WHERE credential_id = $1`, [value.credential.id]);
  if (!key || (challenge.user_id && challenge.user_id !== key.user_id)) throw fail();
  const handle = value.credential.response.userHandle;
  if ((!challenge.user_id && !handle) || (handle && handle !== webauthnUserHandle(key.user_id).toString("base64url"))) throw fail();
  let verification;
  try { const { verifyAuthenticationResponse } = await import("@simplewebauthn/server");
    verification = await verifyAuthenticationResponse({ response: value.credential as AuthenticationResponseJSON,
    expectedChallenge: challenge.challenge, expectedOrigin: webauthnConfig().origins, expectedRPID: webauthnConfig().rpID,
    requireUserVerification: true,
    credential: { id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter), transports: key.transports } }); }
  catch { throw fail(); }
  if (!verification.verified) throw fail();
  // A counter CAS fences concurrent assertions and deletion. Synced passkeys
  // legitimately keep counter=0; single-use random challenges still stop replay.
  const updated = await query(`UPDATE auth_passkeys SET counter = $1, last_used_at = now()
    WHERE id = $2 AND counter = $3 RETURNING id`, [verification.authenticationInfo.newCounter, key.id, key.counter]);
  if (!updated.rowCount) throw fail();
  const [user, profile] = await Promise.all([getAuth().getUser(key.user_id), queryOne(`SELECT approved FROM profiles WHERE user_id = $1`, [key.user_id])]);
  if (user.disabled || !user.emailVerified || profile?.approved !== true) throw fail();
  return c.json({ token: await passkeyToken(key.user_id, key.id) });
});

accountSecurityRoutes.post("/passkeys/:id/remove", recentUser, async (c) => {
  const id = c.req.param("id"), value = await body(c);
  if (!UUID.test(id) || value.confirm !== true) throw fail();
  await securityTransaction(c, async (client) => {
    const result = await client.query(`DELETE FROM auth_passkeys WHERE user_id = $1 AND id = $2 RETURNING id`, [c.get("userId"), id]);
    if (!result.rowCount) throw fail();
    await invalidatePendingEnrollment(client, c.get("userId"));
  });
  return c.json({ removed: true });
});

accountSecurityRoutes.post("/totp/enrollment/start", recentUser, challengeLimit, async (c) => {
  const user = await getAuth().getUser(c.get("userId"));
  const factorIds = (user.multiFactor?.enrolledFactors || []).map((factor) => factor.uid);
  const id = await securityTransaction(c, (client) => newChallenge("totp-enroll", user.uid, randomBytes(32).toString("base64url"), factorIds, client));
  return c.json({ id });
});

accountSecurityRoutes.post("/totp/enrollment/finish", securityUser, challengeLimit, async (c) => {
  const value = await body(c), userId = c.get("userId");
  const enrolled = await securityTransaction(c, async (client) => {
    const challenge = await consumeChallenge(value.id, "totp-enroll", userId, client);
    if (typeof value.factor_uid !== "string" || challenge.factor_ids.includes(value.factor_uid)) return false;
    const user = await getAuth().getUser(userId).catch(() => null);
    if (!user || user.disabled || !user.emailVerified || !user.multiFactor?.enrolledFactors.some((factor) => factor.factorId === "totp" && factor.uid === value.factor_uid)) return false;
    await client.query(`INSERT INTO auth_totp_factors (user_id, factor_uid) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, value.factor_uid]);
    await invalidatePendingEnrollment(client, userId);
    return true;
  }, false); // The one-use ticket is the preauthorized proof, consumed under the same lock.
  if (!enrolled) throw fail(); // commit the consumed ticket even when verification failed
  return c.json({ enrolled: true });
});

// Revoke application trust BEFORE the client calls native Firebase unenroll.
// Removing the last native factor may sign the client out, so completion cannot
// depend on a subsequent API call. Firebase still owns/removes the TOTP secret.
accountSecurityRoutes.post("/totp/:uid/remove", recentUser, async (c) => {
  const value = await body(c), uid = c.req.param("uid");
  if (value.confirm !== true || !uid || uid.length > 256) throw fail();
  await securityTransaction(c, async (client) => {
    await client.query(`DELETE FROM auth_totp_factors WHERE user_id = $1 AND factor_uid = $2`, [c.get("userId"), uid]);
    await invalidatePendingEnrollment(client, c.get("userId"));
  });
  return c.json({ removed: true });
});
