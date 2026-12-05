import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getSecret } from "./secrets.js";
import { query, queryOne } from "./db.js";

export const APPROVAL_WINDOW_SQL = "approval_expires_at > clock_timestamp() AND signup_rejected_at IS NULL";
export const APPROVE_SIGNUP_SQL = `UPDATE profiles
  SET approved = true, approval_token_digest = NULL, approval_expires_at = NULL,
      approval_mail_attempt = NULL, approval_mail_retry_at = NULL
  WHERE user_id = $1 AND approval_token_digest = $2 AND approved = false AND ${APPROVAL_WINDOW_SQL}
  RETURNING user_id, display_name`;

function digest(token: string) {
  return createHash("sha256").update(token).digest();
}

export async function pendingSignupForToken(token: string) {
  if (token.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
    token = token.toLowerCase(); // PostgreSQL formats legacy UUIDs in lowercase.
  } else if (token.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
    return null;
  }
  const candidate = digest(token);
  const profile = await queryOne(
    `SELECT user_id, display_name, approval_token_digest FROM profiles
     WHERE approval_token_digest = $1 AND approved = false AND ${APPROVAL_WINDOW_SQL}`,
    [candidate.toString("hex")],
  );
  if (!profile) return null;
  const stored = Buffer.from(profile.approval_token_digest, "hex");
  return stored.length === candidate.length && timingSafeEqual(stored, candidate) ? profile : null;
}

// Commit the link and immutable mail bytes before calling the provider. The
// snapshot omits the bearer at every insertion point. A retry derives it again
// from the dispatch ID and the installation's dedicated signing key.
export async function dispatchSignupDecision(
  userId: string,
  render: (token: string) => string,
  send: (body: string, idempotencyKey: string) => Promise<void>,
) {
  const key = await getSecret("SIGNUP_DECISION_KEY");
  if (Buffer.byteLength(key) < 32) throw new Error("Signup decision key is unavailable");
  const tokenFor = (id: string) => createHmac("sha256", key)
    .update(JSON.stringify(["signup-decision-v1", userId, id])).digest("base64url");
  const id = randomUUID();
  const token = tokenFor(id);
  const attempt = { id, parts: render(token).split(token) };
  const row = await queryOne<{
    approval_mail_attempt: typeof attempt;
    approval_token_digest: string;
  }>(`UPDATE profiles SET approval_mail_attempt = COALESCE(approval_mail_attempt, $2::jsonb),
       approval_token_digest = COALESCE(approval_token_digest, $3),
       approval_mail_retry_at = clock_timestamp() + interval '1 minute'
     WHERE user_id = $1 AND NOT approved AND NOT approval_email_sent AND ${APPROVAL_WINDOW_SQL}
       AND (approval_mail_retry_at IS NULL OR approval_mail_retry_at <= clock_timestamp())
     RETURNING approval_mail_attempt, approval_token_digest`, [userId, JSON.stringify(attempt), digest(token).toString("hex")]);
  if (!row) return;
  const saved = row.approval_mail_attempt;
  const bearer = tokenFor(saved.id);
  if (digest(bearer).toString("hex") !== row.approval_token_digest) throw new Error("Signup decision key changed");
  await send(saved.parts.join(bearer), `signup-decision-${saved.id}`);
  await query(`UPDATE profiles SET approval_email_sent = true,
      approval_mail_attempt = NULL, approval_mail_retry_at = NULL
    WHERE user_id = $1 AND approval_token_digest = $2`, [userId, row.approval_token_digest]);
}
