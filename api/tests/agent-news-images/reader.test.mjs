// Only Vitest loads these two adapter doubles. Both the reader bundle and the
// Hono handlers (including auth middleware and ownership SQL) are unmodified.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { articleAttachmentRoutes } from '../../src/routes/articleAttachments';
import { articlesRoutes } from '../../src/routes/articles';
import { getPool } from '../../src/lib/db';

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const fixture = process.env.FIXTURE_DIR;
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const article = id(1), feed = id(2), owner = id(3), other = id(4);
const raster = [
  { name: 'panel.png', alt: 'Teal PNG', type: 'image/png', color: '#14645f' },
  { name: 'panel.jpg', alt: 'Amber JPEG', type: 'image/jpeg', color: '#98550e' },
  { name: 'panel.webp', alt: 'Violet WebP', type: 'image/webp', color: '#594387' },
];
const files = [...raster, { name: 'duplicate.png', type: 'image/png' }, { name: 'duplicate.png', type: 'image/png' },
  { name: 'diagram.svg', type: 'image/svg+xml' }, { name: 'notes.pdf', type: 'application/pdf' }];
const uri = n => 'goodbrief://article_attachment/' + id(10 + n);
const fallback = [
  ['Missing image', 'missing.png'], ['Ambiguous image', 'duplicate.png'],
  ['Vector diagram', uri(5)], ['PDF notes', uri(6)],
];
const markdown = [...raster.map((file, i) => [file.alt, i === 0 ? uri(i) : file.name]), ...fallback]
  .map(([alt, target]) => `![${alt}](${target})`).join('\n\n');
const base = `/api/articles/${article}/attachments`;
const policy = readFileSync(new URL('../../../public/_headers', import.meta.url), 'utf8')
  .match(/^\s*Content-Security-Policy:\s*(.+)$/m)[1];
const imageSources = policy.split(';').map(d => d.trim().split(/\s+/)).find(([name]) => name === 'img-src').slice(1);
const allowsImage = url => imageSources.includes(url.protocol) || imageSources.includes(url.origin);

const tokens = new Map();
function identity(uid) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: uid, uid, iat: now, auth_time: now, exp: now + 3600, email_verified: true };
  const encode = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const token = [encode({ alg: 'none' }), encode(claims), 'fixture'].join('.');
  tokens.set(token, claims);
  return token;
}
const ownerToken = identity(owner), otherToken = identity(other);
vi.mock('../../src/lib/firebase.js', () => ({ getAuth: () => ({
  verifyIdToken: async token => {
    if (!tokens.has(token)) throw new Error('Unknown fixture identity');
    return tokens.get(token);
  },
}) }));
const sign = vi.fn();
vi.mock('../../src/lib/articleAttachmentStorage.js', () => ({
  articleAttachmentBucket: () => ({ file: path => ({ getSignedUrl: options => sign(path, options) }) }),
}));

let browser, imageServer, readerServer, imageOrigin, readerOrigin, db;
const images = new Map(), imageReads = [];
beforeAll(async () => {
  const target = new URL(process.env.DATABASE_URL);
  if (target.hostname !== '127.0.0.1' || target.pathname !== '/inline_images' || target.search)
    throw new Error('Run the verifier with its disposable cluster');
  db = getPool();
  browser = await chromium.launch({ channel: 'chrome' });
  const canvasPage = await browser.newPage();
  for (const [i, file] of raster.entries()) {
    const data = await canvasPage.evaluate(({ type, color, alt }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 192; canvas.height = 44;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = color; ctx.fillRect(0, 0, 192, 44);
      ctx.fillStyle = 'white'; ctx.font = 'bold 20px sans-serif'; ctx.fillText(alt, 12, 29);
      return canvas.toDataURL(type);
    }, file);
    expect(data.startsWith('data:' + file.type + ';base64,')).toBe(true);
    images.set(id(10 + i), { type: file.type, bytes: Buffer.from(data.split(',')[1], 'base64') });
  }
  await canvasPage.close();
  await db.query('INSERT INTO profiles(user_id,approved) VALUES ($1,true), ($2,true)', [owner, other]);
  await db.query(`INSERT INTO feeds(id,user_id,title,url,feed_type) VALUES ($1,$2,'Image reports','agent-news://fixture','agent_news')`, [feed, owner]);
  await db.query(`INSERT INTO articles(id,user_id,feed_id,title,url,content_source,content,is_read)
    VALUES ($1,$2,$3,'Attachment field report','agent-news://fixture/report','agent_news',$4,true)`, [article, owner, feed, markdown]);
  for (const [i, file] of files.entries()) {
    const key = id(10 + i);
    await db.query(`INSERT INTO article_attachments(id,user_id,article_id,file_name,mime_type,size_bytes,storage_path,indexing_status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'no_text')`, [key, owner, article, file.name, file.type,
      images.get(key)?.bytes.length || 1, `${owner}/article-attachments/${key}`]);
  }

  imageServer = createServer({ key: readFileSync(join(fixture, 'key.pem')), cert: readFileSync(join(fixture, 'cert.pem')) }, (req, res) => {
    const key = req.url.slice(1);
    imageReads.push({ key, auth: 'authorization' in req.headers });
    const file = images.get(key);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-store' }).end(file.bytes);
  }).listen(0, '127.0.0.1');
  await once(imageServer, 'listening');
  imageOrigin = 'https://127.0.0.1:' + imageServer.address().port;
  sign.mockImplementation(async (path, options) => {
    const key = path.split('/').pop();
    expect(path === owner + '/article-attachments/' + key && images.has(key)).toBe(true);
    expect(options).toMatchObject({ action: 'read', version: 'v4', responseDisposition: 'inline', responseType: images.get(key).type });
    return [imageOrigin + '/' + key];
  });

  const app = new Hono();
  app.route('/api/articles', articleAttachmentRoutes).route('/api/articles', articlesRoutes);
  // Unrelated dashboard data is empty. Article paths always use real routes.
  app.get('/api/auth/approval-status', c => c.json({ approved: true }));
  app.get('/api/auth/security/session', c => c.json({ verification_required: false }));
  app.get('/api/auth/profile', c => c.json({ preferences: {} }));
  app.get('/api/*', c => c.req.path.startsWith('/api/articles') ? c.notFound() : c.json([]));
  app.use('*', async (c, next) => {
    c.header('Content-Security-Policy', policy.replaceAll('{{API_ORIGIN}}', readerOrigin));
    await next();
  });
  app.use('*', serveStatic({ root: join(fixture, 'reader') }));
  readerServer = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  await once(readerServer, 'listening');
  readerOrigin = 'http://localhost:' + readerServer.address().port;
});
afterAll(async () => {
  await browser?.close();
  for (const server of [readerServer, imageServer]) {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
  }
  await db?.end();
});

it('rejects foreign and anonymous reads before signing', async () => {
  for (const path of [base, base + '/' + id(10) + '/inline-image']) {
    for (const [headers, status] of [[{ Authorization: 'Bearer ' + otherToken }, 404], [{}, 401]]) {
      expect((await fetch(readerOrigin + path, { headers })).status).toBe(status);
    }
  }
  expect(sign).toHaveBeenCalledTimes(0);
});

it.each([1280, 390])('renders the stored report under CSP at %ipx', async width => {
  const user = { uid: owner, email: 'reader@example.com', emailVerified: true, apiKey: 'local-fixture', appName: '[DEFAULT]',
    providerData: [], isAnonymous: false, stsTokenManager: { accessToken: ownerToken, refreshToken: 'fixture', expirationTime: Date.now() + 3600000 } };
  const ctx = await browser.newContext({ viewport: { width, height: 1080 }, serviceWorkers: 'block', ignoreHTTPSErrors: true,
    storageState: { cookies: [], origins: [{ origin: readerOrigin, localStorage: [
      { name: 'firebase:authUser:local-fixture:[DEFAULT]', value: JSON.stringify(user) },
    ] }] } });
  const page = await ctx.newPage();
  try {
    const names = new Set([...files.map(f => f.name), 'missing.png']);
    let bare = 0, cspConsole = 0;
    page.on('request', request => {
      const name = new URL(request.url()).pathname.split('/').pop();
      if (names.has(decodeURIComponent(name))) bare++;
    });
    page.on('console', msg => { if (/content security policy|content-security-policy/i.test(msg.text())) cspConsole++; });
    await page.addInitScript(() => {
      window.cspViolations = [];
      document.addEventListener('securitypolicyviolation', e => window.cspViolations.push(e.effectiveDirective));
    });
    await ctx.route('**/*', route => {
      const url = new URL(route.request().url());
      if ([readerOrigin, imageOrigin].includes(url.origin)) return route.continue();
      if (url.hostname === 'identitytoolkit.googleapis.com' && url.pathname.endsWith('/accounts:lookup'))
        return route.fulfill({ json: { users: [{ localId: owner, email: user.email, emailVerified: true }] } });
      return route.abort();
    });
    const beforeReads = imageReads.length;
    sign.mockClear();
    const response = await page.goto(readerOrigin);
    expect(await response.headerValue('content-security-policy')).toBe(policy.replaceAll('{{API_ORIGIN}}', readerOrigin));
    await page.getByText('Attachment field report', { exact: true }).click();
    for (const [i, file] of raster.entries()) {
      const img = page.getByRole('img', { name: file.alt, exact: true });
      await img.waitFor({ timeout: 15000 });
      const src = await img.evaluate(async el => { await el.decode(); return el.naturalWidth > 0 && el.currentSrc; });
      expect(src === imageOrigin + '/' + id(10 + i)).toBe(true);
      expect(allowsImage(new URL(src))).toBe(true);
    }
    expect(allowsImage(new URL('https://storage.googleapis.com'))).toBe(true);
    for (const [alt] of fallback) {
      await page.getByText(alt, { exact: true }).waitFor();
      expect(await page.getByAltText(alt, { exact: true }).count()).toBe(0);
    }
    const body = page.locator('.prose').filter({ hasText: fallback[0][0] });
    expect(await body.locator('img').count()).toBe(3);
    expect(await page.evaluate(() => innerWidth)).toBe(width);
    await page.screenshot({ animations: 'disabled', path: join(process.env.ARTIFACT_DIR, 'article-' + width + '.png'), fullPage: true });
    const reads = imageReads.slice(beforeReads);
    expect(new Set(reads.map(r => r.key))).toEqual(new Set(images.keys()));
    expect(new Set(sign.mock.calls.map(([path]) => path))).toEqual(
      new Set([...images.keys()].map(key => owner + '/article-attachments/' + key)));
    expect(reads.some(r => r.auth)).toBe(false);
    expect(bare).toBe(0);
    expect(cspConsole).toBe(0);
    expect(await page.evaluate(() => window.cspViolations)).toEqual([]);
    const stored = await db.query('SELECT content FROM articles WHERE id=$1', [article]);
    expect(stored.rows[0].content === markdown).toBe(true);
  } finally { await ctx.close(); }
}, 45000);
