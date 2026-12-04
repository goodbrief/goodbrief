import type { Pool } from "pg";
import { decryptPreferenceKeysForMigration, encryptKeySettings, encryptProviderKey, KEY_ENVELOPE_PREFIX } from "./providerKeyEncryption.js";
import { SECRET_KEY_FIELDS, SAVED_KEY } from "./keySettings.js";

// Operator-only script helper, never an API/MCP endpoint. Row locks preserve
// concurrent settings edits; writes modify only credential subtrees. Plaintext
// exists only in memory, never stdout/tempfiles. One transaction per profile.
export async function migrateProviderKeys(pool: Pool, apply: boolean): Promise<{ profiles: number; encrypted: number; legacy: number }> {
  const users = (await pool.query("SELECT user_id FROM profiles ORDER BY user_id")).rows;
  const counts = { profiles: 0, encrypted: 0, legacy: 0 };
  for (const { user_id: user } of users) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='30s'");
      const row = (await client.query("SELECT preferences FROM profiles WHERE user_id=$1 FOR UPDATE", [user])).rows[0];
      if (!row) { await client.query("COMMIT"); continue; }
      const stored = row.preferences || {}, plain = await decryptPreferenceKeysForMigration(user, stored);
      const keys = { ...(stored.api_keys || {}) }, newsletter = { ...(stored.newsletter_config || {}) };
      let changed = false;
      for (const field of SECRET_KEY_FIELDS) {
        const value = keys[field]; if (!value) continue;
        if (typeof value !== "string" || value === SAVED_KEY) throw new Error("Invalid stored credential type");
        if (value.startsWith(KEY_ENVELOPE_PREFIX)) counts.encrypted++;
        else { counts.legacy++; if (apply) { keys[field] = (await encryptKeySettings(user, { [field]: value }))[field]; changed = true; } }
      }
      const value = newsletter.resend_api_key;
      if (value) {
        if (typeof value !== "string" || value === SAVED_KEY) throw new Error("Invalid stored credential type");
        if (value.startsWith(KEY_ENVELOPE_PREFIX)) counts.encrypted++;
        else { counts.legacy++; if (apply) { newsletter.resend_api_key = await encryptProviderKey(user, "newsletter_config.resend_api_key", value); changed = true; } }
      }
      if (changed) {
        const candidate = { ...stored, ...(stored.api_keys ? { api_keys: keys } : {}), ...(stored.newsletter_config ? { newsletter_config: newsletter } : {}) };
        const verified = await decryptPreferenceKeysForMigration(user, candidate);
        if (JSON.stringify(verified) !== JSON.stringify(plain)) throw new Error("Credential round-trip verification failed");
        await client.query("UPDATE profiles SET preferences=$1::jsonb WHERE user_id=$2", [JSON.stringify(candidate), user]);
      }
      counts.profiles++;
      await client.query("COMMIT");
    } catch {
      await client.query("ROLLBACK").catch(() => {});
      throw new Error("Credential migration failed; current profile rolled back. No credential values logged.");
    } finally { client.release(); }
  }
  return counts;
}
