import { performance } from "node:perf_hooks";
type Stage = "public_origins" | "application_import" | "firebase" | "required_secrets" | "security_schema" | "listen";
/** Fixed stage names and numbers only: never log credentials, SQL or errors. */
export class StartupTimings {
  private readonly began = performance.now();
  async step<T>(stage: Stage, work: () => T | Promise<T>): Promise<T> {
    const began = performance.now();
    try { const value = await work(); this.record(stage, began, "ok"); return value; }
    catch (error) { this.record(stage, began, "failed"); throw error; }
  }
  private record(stage: Stage, began: number, status: string) {
    console.log(JSON.stringify({goodbrief_startup_stage:stage,status,
      duration_ms:Math.round(performance.now()-began),elapsed_ms:Math.round(performance.now()-this.began)}));
  }
}

export const SECURITY_SCHEMA_SQL = `SELECT p.id, p.user_id, p.credential_id, p.public_key, p.counter,
    p.transports, p.name, p.created_at, p.last_used_at, t.user_id, t.factor_uid,
    c.id, c.user_id, c.kind, c.challenge, c.factor_ids, c.expires_at,
    s.approval_token_digest, s.approval_expires_at, s.approval_mail_attempt, s.approval_mail_retry_at
    FROM profiles s, auth_passkeys p, auth_totp_factors t, auth_security_challenges c WHERE false`;
