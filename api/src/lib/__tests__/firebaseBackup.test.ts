import { describe, expect, it } from 'vitest';
import { collectAuthRecovery } from '../firebaseBackup.js';

const config = { signIn: { hashConfig: { algorithm: 'SCRYPT', signerKey: 'synthetic', rounds: 8, memoryCost: 14, saltSeparator: '' } } };
describe('native authentication recovery export', () => {
  it('retains credential, provider, claim and MFA fields across pages with matching hash config', async () => {
    const records = [{ localId: 'a', passwordHash: 'synthetic', salt: 'salt', version: 0,
      providerUserInfo: [{ providerId: 'google.com', rawId: '123' }], customAttributes: '{"admin":true}',
      mfaInfo: [{ mfaEnrollmentId: 'factor', totpInfo: {} }] }, { localId: 'b', disabled: true }];
    let n = 0;
    const result = await collectAuthRecovery(async url => {
      if (url.includes('/config')) return config;
      n++;
      if (n === 2) expect(url).toContain('nextPageToken=next%2Fpage');
      return n === 1 ? { users: [records[0]], nextPageToken: 'next/page' } : { users: [records[1]] };
    });
    expect(result.users).toEqual(records);
    expect(result.hash_config).toEqual(config.signIn.hashConfig);
    expect(result.user_count).toBe(2);
  });
  it('fails closed when permission omits the hash config, without leaking provider errors', async () => {
    await expect(collectAuthRecovery(async () => ({}))).rejects.toThrow('Authentication recovery export unavailable');
    await expect(collectAuthRecovery(async () => { throw new Error('private provider credential'); })).rejects.toThrow(/^Authentication recovery export unavailable$/);
    await expect(collectAuthRecovery(async () => ({ ...config, multiTenant: { allowTenants: true } }))).rejects.toThrow();
  });
  it('rejects mixed hash versions and repeating pagination instead of claiming a usable backup', async () => {
    await expect(collectAuthRecovery(async url => url.includes('/config') ? config :
      { users: [{ localId: 'a', passwordHash: 'hash', version: 1 }] })).rejects.toThrow();
    await expect(collectAuthRecovery(async url => url.includes('/config') ? config :
      { users: [], nextPageToken: 'same' })).rejects.toThrow();
  });
});
