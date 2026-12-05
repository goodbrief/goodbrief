import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import type { Auth } from "firebase-admin/auth";
import type { Pool } from "pg";
import { getPool } from "../lib/db.js";
import { getAuth } from "../lib/firebase.js";

class OperatorError extends Error {}

export function parseResetTarget(args: string[]) {
  try {
    const { values } = parseArgs({ args, options: {
      email: { type: "string", multiple: true }, uid: { type: "string", multiple: true },
      confirm: { type: "boolean", multiple: true },
    } });
    const targets = [...(values.email ?? []), ...(values.uid ?? [])];
    const value = targets[0];
    if (targets.length !== 1 || values.confirm?.length !== 1 ||
        !value.trim() || value.trim() !== value || value.startsWith("--")) throw new Error();
    return { by: values.email ? "email" as const : "uid" as const, value };
  } catch {
    throw new OperatorError("Use exactly one of --email EMAIL or --uid UID and include --confirm.");
  }
}

type Directory = Pick<Auth, "getUser" | "getUserByEmail" | "updateUser" | "revokeRefreshTokens">;

export async function resetAccountSecurity(pool: Pool, auth: Directory, target: ReturnType<typeof parseResetTarget>) {
  const lookup = () => target.by === "uid" ? auth.getUser(target.value) : auth.getUserByEmail(target.value);
  const { uid } = await lookup();
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [uid]);
    const profile = await client.query("SELECT 1 FROM profiles WHERE user_id = $1 FOR UPDATE", [uid]);
    const user = await lookup();
    if (!profile.rowCount || user.uid !== uid) throw new OperatorError("Check that the selector identifies an existing profile in this installation.");

    const passkeys = await client.query("DELETE FROM auth_passkeys WHERE user_id = $1", [uid]);
    const totp = await client.query("DELETE FROM auth_totp_factors WHERE user_id = $1", [uid]);
    const challenges = await client.query("DELETE FROM auth_security_challenges WHERE user_id = $1", [uid]);

    // Firebase operations cannot roll back. Keep SQL trust in force until
    // both calls succeed, including when retrying a partially completed reset.
    const nativeFactors = user.multiFactor?.enrolledFactors.length ?? 0;
    const updated = await auth.updateUser(uid, { multiFactor: { enrolledFactors: null } });
    if (updated.uid !== uid || updated.multiFactor?.enrolledFactors.length) {
      throw new OperatorError("Firebase factor removal could not be verified. Check operator access and retry the same account.");
    }
    await auth.revokeRefreshTokens(uid);
    await client.query("COMMIT");
    return { passkeys: passkeys.rowCount, trustedTotp: totp.rowCount, challenges: challenges.rowCount, nativeFactors };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}

async function main() {
  const target = parseResetTarget(process.argv.slice(2));
  try {
    if (!["postgres:", "postgresql:"].includes(new URL(process.env.DATABASE_URL ?? "").protocol)) throw new Error();
  } catch { throw new OperatorError("Set DATABASE_URL to the installation's PostgreSQL connection URL."); }
  if (!process.env.GCP_PROJECT?.trim()) throw new OperatorError("Set GCP_PROJECT to the installation's Firebase project.");
  const pool = getPool();
  try {
    console.info(JSON.stringify(await resetAccountSecurity(pool, getAuth(), target)));
  } finally { await pool.end(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error: unknown) => {
    console.error(error instanceof OperatorError ? error.message : "Reset could not complete. Check installation access and retry the same account.");
    process.exitCode = 1;
  });
}
