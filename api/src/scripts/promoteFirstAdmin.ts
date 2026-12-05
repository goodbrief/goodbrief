import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import type { Auth } from "firebase-admin/auth";
import type { Pool } from "pg";
import { getPool } from "../lib/db.js";
import { getAuth } from "../lib/firebase.js";
import { APPROVAL_WINDOW_SQL } from "../lib/signupDecision.js";
import { deletionAuditId } from "../lib/userDeletion.js";

class OperatorError extends Error {}

export function parseTarget(args: string[]) {
  const usage = "Use exactly one of --email EMAIL or --uid UID, optionally followed by --force.";
  try {
    const { values } = parseArgs({ args, options: {
      email: { type: "string", multiple: true }, uid: { type: "string", multiple: true }, force: { type: "boolean" },
    } });
    const targets = [...(values.email ?? []), ...(values.uid ?? [])];
    const value = targets[0];
    if (targets.length !== 1 || !value.trim() || value !== value.trim() || value.startsWith("--")) throw new Error();
    return { by: values.email ? "email" as const : "uid" as const, value, force: values.force === true };
  } catch { throw new OperatorError(usage); }
}

type Directory = Pick<Auth, "getUser" | "getUserByEmail" | "listUsers" | "setCustomUserClaims">;

export async function promoteFirstAdmin(pool: Pool, auth: Directory, target: ReturnType<typeof parseTarget>) {
  const lookup = () => target.by === "uid" ? auth.getUser(target.value) : auth.getUserByEmail(target.value);
  const { uid } = await lookup();
  const exists = "Another administrator already exists. Use --force to grant an additional administrator.";
  // Scan claim-only admins before taking a database lock. Competing command
  // invocations always record a DB role first, checked again under the lock.
  if (!target.force) {
    let page: string | undefined;
    do {
      const users = await auth.listUsers(1000, page);
      if (users.users.some(u => u.uid !== uid && u.customClaims?.admin === true)) throw new OperatorError(exists);
      page = users.pageToken;
    } while (page);
  }
  const client = await pool.connect();
  let discard = false;
  let needsClaim: boolean;
  try {
    await client.query("BEGIN");
    await client.query("LOCK TABLE user_roles IN SHARE ROW EXCLUSIVE MODE");
    if (!target.force) {
      const other = await client.query("SELECT 1 FROM user_roles WHERE role = 'admin' AND user_id <> $1 LIMIT 1", [uid]);
      if (other.rowCount) throw new OperatorError(exists);
    }

    // Recheck the requested identity after enumeration, immediately before the grant.
    const current = await lookup();
    if (current.uid !== uid || current.disabled || !current.email || current.emailVerified !== true) {
      throw new OperatorError("Promotion requires an enabled account with a verified email.");
    }
    const profile = await client.query(
      "SELECT approved FROM profiles WHERE user_id = $1 AND signup_rejected_at IS NULL FOR UPDATE", [uid],
    );
    if (!profile.rowCount) throw new OperatorError("Promotion requires an existing profile that has not been rejected.");
    const grant = await client.query(
      "INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin') ON CONFLICT (user_id, role) DO NOTHING", [uid],
    );
    const approved = profile.rows[0].approved;
    needsClaim = current.customClaims?.admin !== true;
    const hadRole = grant.rowCount === 0;
    const alreadyAdmin = hadRole || !needsClaim;
    if (!target.force && alreadyAdmin && !(hadRole && approved)) {
      throw new OperatorError("This account already has a partial administrator grant. Review it before using --force.");
    }
    if (!approved) {
      // The transaction may have waited for a role or profile lock past the deadline.
      const result = await client.query(`UPDATE profiles SET approved = true, approval_token_digest = NULL, approval_expires_at = NULL,
          approval_mail_attempt = NULL, approval_mail_retry_at = NULL
        WHERE user_id = $1 AND approved = false AND ${APPROVAL_WINDOW_SQL}`, [uid]);
      if (!result.rowCount) throw new OperatorError("The signup is no longer within its approval window.");
    }
    if (grant.rowCount || !approved) {
      await client.query(`INSERT INTO error_logs (source, function_name, level, message, details)
        VALUES ('auth', 'audit-promote-first-admin', 'info', 'Operator granted administrator access', $1)`,
        [{ audit_id: deletionAuditId(uid), forced: target.force }]);
    }
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }

  // The DB role is already authoritative. Never leave an orphaned Firebase claim
  // if the SQL grant or audit fails. A repeat can finish the existing grant.
  if (needsClaim) {
    try {
      const current = await lookup();
      if (current.uid !== uid || !current.email || !current.emailVerified || current.disabled) throw new Error();
      if (current.customClaims?.admin !== true) {
        await auth.setCustomUserClaims(uid, { ...current.customClaims, admin: true });
      }
    } catch {
      throw new OperatorError("The database administrator grant is recorded. Check Firebase access and rerun for the same account to finish the claim.");
    }
  }
}

async function main() {
  const target = parseTarget(process.argv.slice(2));
  try {
    if (!["postgres:", "postgresql:"].includes(new URL(process.env.DATABASE_URL ?? "").protocol)) throw new Error();
  } catch { throw new OperatorError("Set DATABASE_URL to the installation's PostgreSQL connection URL."); }
  if (!process.env.GCP_PROJECT?.trim()) throw new OperatorError("Set GCP_PROJECT to the installation's Firebase project.");
  const pool = getPool();
  try {
    await promoteFirstAdmin(pool, getAuth(), target);
    console.info("Administrator role, approval and Firebase claim verified.");
  } finally { await pool.end(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(error instanceof OperatorError ? error.message :
      "Promotion could not complete. Check the account, DATABASE_URL, GCP_PROJECT and operator permissions, then retry the same account.");
    process.exitCode = 1;
  });
}
