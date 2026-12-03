import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireApi = createRequire(path.join(root, 'api/package.json'));
const { initializeApp, deleteApp } = requireApi('firebase-admin/app');
const { getAuth } = requireApi('firebase-admin/auth');
const { Client } = requireApi('pg');
const target = new URL(process.env.DATABASE_URL || 'postgresql://invalid');
if (process.env.GCP_PROJECT !== 'demo-goodbrief-local' ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST !== '127.0.0.1:9099' ||
    target.hostname !== '127.0.0.1' || target.port !== '15434' || target.pathname !== '/goodbrief_local') {
  throw new Error('Local fixture safety checks failed');
}
const settings = JSON.parse(fs.readFileSync(path.join(root, '.local-dev/settings.json'), 'utf8'));
const app = initializeApp({ projectId: 'demo-goodbrief-local' });
const auth = getAuth(app);

if (!process.argv.includes('--smoke')) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    if ((await client.query('SELECT current_database() AS name')).rows[0].name !== 'goodbrief_local') throw new Error('Wrong fixture database');
    for (const user of settings.users) {
      try { await auth.getUser(user.uid); }
      catch (error) {
        if (error.code !== 'auth/user-not-found') throw error;
        await auth.createUser({ uid: user.uid, email: user.email, password: user.password, emailVerified: user.verified, displayName: user.uid });
      }
      await auth.setCustomUserClaims(user.uid, { admin: user.admin });
      await client.query('INSERT INTO profiles(user_id,display_name,approved) VALUES($1,$2,$3) ON CONFLICT(user_id) DO NOTHING', [user.uid, user.uid, user.approved]);
    }
  } finally { await client.end(); }
  console.log('Three synthetic local auth/profile fixtures prepared; production identities are untouched.');
} else {
  async function login(user) {
    const response = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=local-emulator-only', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password, returnSecureToken: true }),
    });
    if (!response.ok) throw new Error('Local fixture sign-in failed');
    return (await response.json()).idToken;
  }
  async function api(route, token, method = 'GET', body) {
    return fetch('http://127.0.0.1:8081' + route, { method,
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  if ((await api('/api/feeds')).status !== 401) throw new Error('Unauthenticated boundary failed');
  for (const user of settings.users) {
    const token = await login(user);
    const response = await api('/api/feeds', token);
    if (response.status !== (user.approved && user.verified ? 200 : 403)) throw new Error('Local verification/approval gate failed');
  }
  const token = await login(settings.users[0]);
  for (const route of ['/api/feeds', '/api/articles', '/api/tags', '/api/stories', '/api/auth/profile']) {
    if ((await api(route, token)).status !== 200) throw new Error('Local data endpoint failed: ' + route);
  }
  const created = await api('/api/tags', token, 'POST', { name: 'Local smoke ' + Date.now() });
  if (created.status !== 200) throw new Error('Local tag create failed');
  const tag = await created.json();
  const changed = await api('/api/tags/' + tag.id, token, 'PATCH', { name: 'Updated local smoke' });
  if (changed.status !== 200) throw new Error('Local tag update failed');
  if ((await api('/api/tags/' + tag.id, token, 'DELETE')).status !== 200) throw new Error('Local tag cleanup failed');
  console.log('Local real-HTTP smoke passed: sign-in, approval/email gates, data reads and tag CRUD.');
}
await deleteApp(app);
