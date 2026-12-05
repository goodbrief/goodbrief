import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CORS_POLICY as policy } from '../api/src/lib/publicOrigins.ts';
import worker, { CORS_POLICY } from '../infra/edge-worker/worker.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const origin = 'https://app.goodbrief.co';
function preflight(extra = {}) {
  return new Request('https://api-app.goodbrief.co/api/articles', {method:'OPTIONS', headers:{
    Origin:origin, 'Access-Control-Request-Method':'GET',
    'Access-Control-Request-Headers':'authorization, content-type', ...extra}});
}
test('edge and origin have exactly the same default CORS policy', () => {
  assert.deepEqual(CORS_POLICY,policy);
  assert.equal(policy.maxAge,600);
  assert.ok(!JSON.stringify(policy).includes('*'));
});
test('valid preflight is policy-only, never waking the API or exposing credentials', async () => {
  globalThis.fetch = () => { throw new Error('Origin must not be contacted'); };
  const r = await worker.fetch(preflight(),{});
  assert.equal(r.status,204); assert.equal(await r.text(),'');
  assert.equal(r.headers.get('Access-Control-Allow-Origin'),origin);
  assert.equal(r.headers.get('Access-Control-Max-Age'),'600');
  assert.equal(r.headers.get('Access-Control-Allow-Credentials'),null);
  assert.equal(r.headers.get('Set-Cookie'),null);
  assert.equal(r.headers.get('Cache-Control'),'no-store');
  assert.match(r.headers.get('Vary'),/Origin.*Request-Method.*Request-Headers/);
});
test('origins, methods and requested headers are fail-closed, including mixed valid/invalid headers', async () => {
  globalThis.fetch = () => { throw new Error('Invalid preflight must not reach origin'); };
  for (const headers of [
    {Origin:'https://app.goodbrief.co.attacker.test'}, {Origin:'null'},
    {'Access-Control-Request-Method':'TRACE'}, {'Access-Control-Request-Method':'get'},
    {'Access-Control-Request-Headers':'Authorization, X-Edge-Token'},
    {'Access-Control-Request-Headers':'Authorization,'}, {'Origin':''},
  ]) {
    const r = await worker.fetch(preflight(headers),{});
    assert.equal(r.status,403); assert.equal(r.headers.get('Access-Control-Allow-Origin'),null);
    assert.equal(r.headers.get('Access-Control-Max-Age'),null);
  }
});
test('header names are case insensitive; missing requested headers is permitted', async () => {
  const r = preflight({'Access-Control-Request-Headers':'AUTHORIZATION, Content-Type'});
  assert.equal((await worker.fetch(r,{})).status,204);
  r.headers.delete('Access-Control-Request-Headers');
  assert.equal((await worker.fetch(r,{})).status,204);
});
test('localhost preflights require the explicit local Worker binding', async () => {
  globalThis.fetch = () => { throw new Error('Origin must not be contacted'); };
  for (const Origin of ['http://localhost:5173', 'http://localhost:8080']) {
    for (const env of [{}, {ALLOW_LOCALHOST_CORS:'false'}, {ALLOW_LOCALHOST_CORS:'invalid'}]) {
      const response = await worker.fetch(preflight({ Origin }), env);
      assert.equal(response.status, 403);
      assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    }
    const response = await worker.fetch(preflight({ Origin }), {ALLOW_LOCALHOST_CORS:'true'});
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), Origin);
  }
  const otherPort = await worker.fetch(preflight({ Origin: 'http://localhost:5174' }), {ALLOW_LOCALHOST_CORS:'true'});
  assert.equal(otherPort.status, 403);
});
test('actual authenticated requests still forward unchanged, overriding a caller edge token', async () => {
  let seen;
  globalThis.fetch = async (req,options) => {seen={req,options};return new Response('upstream',{status:401});};
  const request = new Request('https://api-app.goodbrief.co/api/articles?limit=50', {
    headers:{Authorization:'Bearer synthetic-user', 'X-Edge-Token':'caller-controlled'}});
  const r = await worker.fetch(request,{ORIGIN_HOST:'origin.example.com',EDGE_TOKEN:'synthetic-edge'});
  assert.equal(r.status,401); assert.equal(new URL(seen.req.url).hostname,'origin.example.com');
  assert.equal(seen.req.headers.get('Authorization'),'Bearer synthetic-user');
  assert.equal(seen.req.headers.get('X-Edge-Token'),'synthetic-edge');
  assert.equal(seen.options,undefined);
});
test('only successful cached-image responses get the shared image TTL', async () => {
  let options, calls=0;
  globalThis.fetch = async (_req,opts) => {calls++;options=opts;return new Response('ok');};
  const env={ORIGIN_HOST:'origin.example.com',EDGE_TOKEN:'synthetic'};
  await worker.fetch(new Request('https://api-app.goodbrief.co/api/storage/cached-image/hash'),env);
  assert.deepEqual(options.cf, { cacheEverything: true, cacheTtlByStatus: { '200-299': 2592000, '300-599': -1 } });
  await worker.fetch(new Request('https://api-app.goodbrief.co/health',{method:'OPTIONS'}),env);
  assert.equal(calls,2);assert.equal(options,undefined);
});

const proxyEnv = { ORIGIN_HOST: 'origin.example.com', EDGE_TOKEN: 'synthetic' };
const rateBindings = ['OAUTH_REGISTER_LIMIT', 'OAUTH_AUTHORIZE_LIMIT', 'OAUTH_TOKEN_LIMIT',
  'AUTH_LIMIT', 'SECURITY_LIMIT', 'NEWSLETTER_LIMIT'];
function rateRequest(path, method, ip = '192.0.2.9', extra = {}) {
  return new Request('https://api.example.com' + path, { method, headers: {
    'CF-Connecting-IP': ip, 'X-Forwarded-For': '198.51.100.11', ...extra,
  } });
}

test('protected routes use fixed per-IP counters and reject before fetching the origin', async () => {
  const env = { ...proxyEnv };
  const calls = [];
  for (const name of rateBindings) {
    env[name] = { limit: async ({ key }) => { calls.push([name, key]); return { success: false }; } };
  }
  globalThis.fetch = assert.fail;
  for (const [method, path, binding, scope] of [
    ['POST', '/oauth/register', 'OAUTH_REGISTER_LIMIT', 'register'],
    ['GET', '/oauth/authorize?state=sample', 'OAUTH_AUTHORIZE_LIMIT', 'authorize'],
    ['HEAD', '/oauth/authorize', 'OAUTH_AUTHORIZE_LIMIT', 'authorize'],
    ['POST', '/oauth/token', 'OAUTH_TOKEN_LIMIT', 'token'],
    ['POST', '/oauth/%74oken', 'OAUTH_TOKEN_LIMIT', 'token'],
    ['GET', '/api/auth/profile', 'AUTH_LIMIT', 'profile-read'],
    ['PATCH', '/api/auth/profile', 'AUTH_LIMIT', 'profile-write'],
    ['POST', '/api/auth/profile', 'AUTH_LIMIT', 'profile-write'],
    ['GET', '/api/auth/approve/sample', 'AUTH_LIMIT', 'approval'],
    ['POST', '/api/auth/deny/another-sample', 'AUTH_LIMIT', 'approval'],
    ['POST', '/api/auth/newsletter-address', 'AUTH_LIMIT', 'auth-post'],
    ['GET', '/api/auth/security/session', 'SECURITY_LIMIT', 'read'],
    ['POST', '/api/auth/security/passkeys/authenticate/verify', 'SECURITY_LIMIT', 'ceremony'],
    ['POST', '/api/content/newsletter', 'NEWSLETTER_LIMIT', 'mail'],
  ]) {
    const r = await worker.fetch(rateRequest(path, method, '192.0.2.9', { Origin: origin }), env);
    assert.deepEqual(calls.splice(0), [[binding, scope + ':192.0.2.9']], path);
    assert.equal(r.status, 429);
    assert.equal(r.headers.get('Retry-After'), '60');
    assert.equal(r.headers.get('Cache-Control'), 'no-store');
    assert.match(r.headers.get('Content-Type'), /application\/json/);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), origin);
    assert.equal(r.headers.get('Access-Control-Expose-Headers'), 'Retry-After');
    assert.deepEqual(await r.json(), { error: 'Too many requests' });
  }
});

test('a newsletter provider can deliver until limited and another IP still reaches the origin', async () => {
  const seen = new Set();
  const env = { ...proxyEnv, NEWSLETTER_LIMIT: { limit: async ({ key }) => {
    const success = !seen.has(key);
    seen.add(key);
    return { success };
  } } };
  const forwarded = [];
  globalThis.fetch = async req => {
    assert.equal(req.headers.get('X-Edge-Token'), proxyEnv.EDGE_TOKEN);
    forwarded.push(await req.text());
    return new Response(null, { status: 204 });
  };
  for (const [ip, status] of [['192.0.2.1', 204], ['192.0.2.1', 429], ['192.0.2.2', 204]]) {
    const req = new Request(rateRequest('/api/content/newsletter', 'POST', ip), { body: 'sample' });
    const r = await worker.fetch(req, env);
    assert.equal(r.status, status);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.deepEqual(forwarded, ['sample', 'sample']);
});

test('preflights, other auth reads and unrelated paths do not consume a counter', async () => {
  const env = { ...proxyEnv };
  let checks = 0;
  for (const name of rateBindings) {
    env[name] = { limit: () => { checks++; return { success: false }; } };
  }
  let forwards = 0;
  globalThis.fetch = () => { forwards++; return new Response(null, { status: 204 }); };
  const options = rateRequest('/api/auth/profile', 'OPTIONS', '192.0.2.1', {
    Origin: origin, 'Access-Control-Request-Method': 'POST',
  });
  assert.equal((await worker.fetch(options, env)).status, 204);
  assert.equal(forwards, 0);
  const unrelated = [['GET', '/api/auth/approval-status'], ['GET', '/api/auth/approved'],
    ['GET', '/api/content/newsletter'], ['POST', '/api/authentication/profile'],
    ['GET', '/api/storage/cached-image/sample'], ['GET', '/health']];
  for (const [method, path] of unrelated) {
    assert.equal((await worker.fetch(rateRequest(path, method), env)).status, 204);
  }
  assert.equal(checks, 0);
  assert.equal(forwards, unrelated.length);
});

test('missing or unavailable bindings warn once and preserve origin authorization', async t => {
  const warnings = t.mock.method(console, 'warn', () => {});
  const env = { ...proxyEnv, OAUTH_REGISTER_LIMIT: { limit: async () => { throw new Error('internal'); } } };
  let forwarded = 0;
  globalThis.fetch = req => {
    assert.equal(req.headers.get('X-Edge-Token'), proxyEnv.EDGE_TOKEN);
    forwarded++;
    return new Response(null, { status: 401 });
  };
  for (const path of ['/oauth/token', '/oauth/token', '/oauth/register']) {
    assert.equal((await worker.fetch(rateRequest(path, 'POST'), env)).status, 401);
  }
  assert.equal(forwarded, 3);
  assert.equal(warnings.mock.callCount(), 2);
  assert.match(warnings.mock.calls[0].arguments[0], /OAUTH_TOKEN_LIMIT/);
  assert.match(warnings.mock.calls[1].arguments[0], /OAUTH_REGISTER_LIMIT/);
});

test('both reader hosting configs send the one-year HSTS policy', () => {
  const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const firebase = JSON.parse(readFileSync(new URL('../infra/firebase-hosting/firebase.example.json', import.meta.url)));
  const expected = 'max-age=31536000; includeSubDomains';
  assert.equal(headers.match(/^ +Strict-Transport-Security: (.+)$/m)?.[1], expected);
  const general = firebase.hosting.headers.find(rule => rule.source === '**');
  assert.equal(general.headers.find(header => header.key === 'Strict-Transport-Security')?.value, expected);
});
