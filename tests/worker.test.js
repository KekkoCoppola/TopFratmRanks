import { test, assert, assertEqual } from './harness.js';
import { handle } from '../worker/src/index.js';
import { HttpError, errorJson } from '../worker/src/http.js';

export const KEY = 'k'.repeat(43);
export const ORIGIN = 'http://localhost:8123';
export const WORKER = 'https://trv-publish.example.workers.dev';

export function fakeKV(init) {
  const map = new Map(Object.entries(init || {}));
  return {
    map,
    async get(k) { return map.has(k) ? map.get(k) : null; },
    async put(k, v, opts) { map.set(k, String(v)); map.set('__opts:' + k, JSON.stringify(opts || {})); },
    async delete(k) { map.delete(k); }
  };
}

export function makeEnv(extra) {
  return Object.assign({
    PUBLISH_KEY: KEY,
    ALLOWED_ORIGINS: 'https://kekkocoppola.github.io,http://localhost:8123',
    TRV_KV: fakeKV()
  }, extra || {});
}

// routes: [[match(url, init) -> bool, respond(url, init) -> Response]]
export function fakeFetch(routes) {
  const calls = [];
  const f = async (url, init) => {
    url = String(url);
    init = init || {};
    calls.push({ url, init });
    for (const [match, respond] of routes || []) {
      if (match(url, init)) return respond(url, init);
    }
    throw new Error('unexpected fetch ' + url);
  };
  f.calls = calls;
  return f;
}

export function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

// Duck-typed request: a real browser Request drops the forbidden Origin header.
export function req(method, path, opts) {
  opts = opts || {};
  const headers = new Headers(opts.headers || {});
  const origin = 'origin' in opts ? opts.origin : ORIGIN;
  if (origin) headers.set('Origin', origin);
  if (opts.key !== undefined) headers.set('X-Publish-Key', opts.key);
  const text = opts.body === undefined ? '' : JSON.stringify(opts.body);
  if (opts.body !== undefined) headers.set('Content-Type', 'application/json');
  return {
    method,
    url: WORKER + path,
    headers,
    body: opts.stream || null,
    async json() { return JSON.parse(text); },
    async text() { return text; }
  };
}

export async function call(r, env, fetchImpl) {
  const res = await handle(r, env || makeEnv(), { fetch: fetchImpl || fakeFetch([]) });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch (e) { body = text; }
  return { res, status: res.status, body, text };
}

/* ---------------- Task 2: router, CORS, key, status ---------------- */

test('options preflight from allowed origin', async () => {
  const { res, status } = await call(req('OPTIONS', '/status'));
  assertEqual(status, 204);
  assertEqual(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const allow = res.headers.get('Access-Control-Allow-Headers') || '';
  assert(/X-Publish-Key/i.test(allow), 'allow headers has X-Publish-Key: ' + allow);
  assert(/Content-Type/i.test(allow), 'allow headers has Content-Type: ' + allow);
});

test('options from other origin', async () => {
  const { res, status } = await call(req('OPTIONS', '/status', { origin: 'https://evil.example' }));
  assertEqual(status, 403);
  assertEqual(res.headers.get('Access-Control-Allow-Origin'), null);
});

test('status without key', async () => {
  const { status, body } = await call(req('GET', '/status'));
  assertEqual(status, 401);
  assertEqual(body.error, 'bad_key');
});

test('status with wrong key', async () => {
  const { status } = await call(req('GET', '/status', { key: 'nope' }));
  assertEqual(status, 401);
});

test('status with key plus newline', async () => {
  const { status } = await call(req('GET', '/status', { key: '  ' + KEY + '\n' }));
  assertEqual(status, 200);
});

test('status shape', async () => {
  const { status, body } = await call(req('GET', '/status', { key: KEY }));
  assertEqual(status, 200);
  assertEqual(body, { youtube: { connected: false, channelTitle: null }, tiktok: { configured: false, username: null } });
});

test('unknown path', async () => {
  const { status, body } = await call(req('GET', '/nope', { key: KEY }));
  assertEqual(status, 404);
  assertEqual(body.error, 'not_found');
});

test('error body never echoes secrets', async () => {
  const env = makeEnv({ GOOGLE_CLIENT_SECRET: 'gs-secret-456', ZERNIO_API_KEY: 'zk-secret-123' });
  const raw = 'upstream said zk-secret-123 / gs-secret-456 / ' + KEY;
  const r1 = await errorJson(new HttpError(502, 'upstream_error', raw), ORIGIN, env).text();
  const r2 = await errorJson(new Error(raw), ORIGIN, env).text();
  for (const text of [r1, r2]) {
    assert(text.indexOf('zk-secret-123') < 0, 'leaks ZERNIO_API_KEY: ' + text);
    assert(text.indexOf('gs-secret-456') < 0, 'leaks GOOGLE_CLIENT_SECRET: ' + text);
    assert(text.indexOf(KEY) < 0, 'leaks PUBLISH_KEY: ' + text);
  }
  assert(/upstream_error/.test(r1), 'keeps the error code: ' + r1);
});
