import { requiredEnv } from "./deploymentEnv.js";
import { GoogleAuth } from 'google-auth-library';

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
export type AuthRecoverySnapshot = {
  format: 'goodbrief-auth-recovery-v1'; project: string; exported_at: string;
  user_count: number; hash_config: Record<string, unknown>; users: Record<string, unknown>[];
};
interface RecoveryResponse {
  multiTenant?: { allowTenants?: boolean };
  signIn?: { hashConfig?: Record<string, unknown> };
  users?: Record<string, unknown>[];
  nextPageToken?: string;
}

type Reader = (url: string) => Promise<RecoveryResponse>;

/** Native export includes password hashes, provider links, claims and MFA metadata.
 * TOTP shared secrets are deliberately unavailable from Google's export API.
 * Never log response bodies/errors: both account and hash config are secrets.
 */
export async function collectAuthRecovery(read?: Reader): Promise<AuthRecoverySnapshot> {
  try {
    const project = requiredEnv("GCP_PROJECT");
    const client = read ? undefined : await auth.getClient();
    const get: Reader = read || (async url => (await client!.request<RecoveryResponse>({ url, timeout: 30_000, retry: false })).data);
    const config = await get(`https://identitytoolkit.googleapis.com/admin/v2/projects/${project}/config`);
    if (config.multiTenant?.allowTenants) throw new Error();
    const hash = config.signIn?.hashConfig;
    if (hash?.algorithm !== 'SCRYPT' || !hash.signerKey || !Number.isInteger(hash.rounds) ||
        !Number.isInteger(hash.memoryCost) || typeof hash.saltSeparator !== 'string') throw new Error();
    const users: Record<string, unknown>[] = [];
    const ids = new Set<string>();
    const tokens = new Set<string>();
    let token = '';
    do {
      const page = await get(`https://identitytoolkit.googleapis.com/v1/projects/${project}/accounts:batchGet?maxResults=1000${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`);
      if (page.users !== undefined && !Array.isArray(page.users)) throw new Error();
      for (const user of page.users || []) {
        if (!user.localId || typeof user.localId !== 'string' || ids.has(user.localId) ||
            (user.passwordHash && user.version !== undefined && user.version !== 0)) throw new Error();
        ids.add(user.localId); users.push(user);
      }
      token = page.nextPageToken || '';
      if (typeof token !== 'string' || (token && tokens.has(token))) throw new Error();
      if (token) tokens.add(token);
    } while (token);
    return { format: 'goodbrief-auth-recovery-v1', project, exported_at: new Date().toISOString(),
      user_count: users.length, hash_config: hash, users };
  } catch { throw new Error('Authentication recovery export unavailable'); }
}
