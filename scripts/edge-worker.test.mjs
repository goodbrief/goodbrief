import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { CORS_POLICY } from '../infra/edge-worker/worker.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
const origin = 'https://app.goodbrief.co';
function preflight(extra = {}) {
  return new Request('https://api-app.goodbrief.co/api/articles', {method:'OPTIONS', headers:{
    Origin:origin, 'Access-Control-Request-Method':'GET',
    'Access-Control-Request-Headers':'authorization, content-type', ...extra}});
}
test('edge and origin have exactly the same narrow CORS policy', () => {
  const source = readFileSync(new URL('../api/src/lib/corsPolicy.ts', import.meta.url),'utf8');
  const policy = JSON.parse(source.match(/export const CORS_POLICY = (\{[\s\S]*?\});/)[1]);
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
test('immutable image cache and non-CORS OPTIONS forwarding stay unchanged', async () => {
  let options, calls=0;
  globalThis.fetch = async (_req,opts) => {calls++;options=opts;return new Response('ok');};
  const env={ORIGIN_HOST:'origin.example.com',EDGE_TOKEN:'synthetic'};
  await worker.fetch(new Request('https://api-app.goodbrief.co/api/storage/cached-image/hash'),env);
  assert.equal(options.cf.cacheTtl,2592000);
  await worker.fetch(new Request('https://api-app.goodbrief.co/health',{method:'OPTIONS'}),env);
  assert.equal(calls,2);assert.equal(options,undefined);
});
