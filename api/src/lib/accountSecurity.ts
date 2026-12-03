import { createHash } from "node:crypto";
import { queryOne } from "./db.js";

export interface SecurityClaims {
  auth_time?: number;
  firebase?: { sign_in_provider?: string; sign_in_second_factor?: string; second_factor_identifier?: string };
  goodbrief_passkey?: unknown;
  goodbrief_passkey_at?: unknown;
}

export type SecurityEvidence = {
  provider?: string;
  totpUid?: string;
  passkeyId?: string;
  passkeyAt?: number;
};

export function securityEvidence(decoded: SecurityClaims): SecurityEvidence {
  return {
    provider: decoded.firebase?.sign_in_provider,
    totpUid: decoded.firebase?.sign_in_second_factor === "totp" ? decoded.firebase.second_factor_identifier : undefined,
    passkeyId: typeof decoded.goodbrief_passkey === "string" ? decoded.goodbrief_passkey : undefined,
    passkeyAt: typeof decoded.goodbrief_passkey_at === "number" ? decoded.goodbrief_passkey_at : undefined,
  };
}

export function webauthnUserHandle(userId: string): Buffer {
  return createHash("sha256").update(`GoodBrief WebAuthn user\0${userId}`).digest();
}

/** Never cache this decision: adding/removing a factor must affect cached JWTs. */
type SecurityState = { required: boolean; passkey_active: boolean; totp_active: boolean };
type SecurityLookup = (sql: string, params: unknown[]) => Promise<SecurityState | null>;
export async function securitySessionAllowed(userId: string, evidence: SecurityEvidence, lookup: SecurityLookup = queryOne): Promise<boolean> {
  const state = await lookup(
    `SELECT
       (EXISTS (SELECT 1 FROM auth_passkeys WHERE user_id = $1)
        OR EXISTS (SELECT 1 FROM auth_totp_factors WHERE user_id = $1)) AS required,
       EXISTS (SELECT 1 FROM auth_passkeys WHERE user_id = $1 AND id::text = $2) AS passkey_active,
       EXISTS (SELECT 1 FROM auth_totp_factors WHERE user_id = $1 AND factor_uid = $3) AS totp_active`,
    [userId, evidence.passkeyId || "", evidence.totpUid || ""],
  );
  if (!state) throw new Error("Account security state unavailable");
  if (evidence.totpUid && state.totp_active === true) return true;
  if (evidence.passkeyId) {
    return evidence.provider === "custom" && state.passkey_active === true &&
      Number.isFinite(evidence.passkeyAt) && evidence.passkeyAt > 0 && evidence.passkeyAt <= Math.floor(Date.now() / 1000);
  }
  return state.required !== true || state.totp_active === true;
}

export function isRecentSecurityLogin(decoded: SecurityClaims, now = Math.floor(Date.now() / 1000)) {
  const evidence = securityEvidence(decoded);
  // A Firebase custom token can be exchanged more than once during its TTL.
  // Bind sensitive actions to the WebAuthn verification time as well as auth_time.
  const times = evidence.passkeyId && !evidence.totpUid ? [decoded.auth_time, evidence.passkeyAt] : [decoded.auth_time];
  return times.every((time) => Number.isFinite(time) && now - time >= 0 && now - time <= 5 * 60);
}
