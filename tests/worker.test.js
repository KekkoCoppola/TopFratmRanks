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

/* ---------------- Task 3: YouTube connect, callback, token ---------------- */

const YT_SCOPES = 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly';
const YT_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const YT_TOKEN = 'https://oauth2.googleapis.com/token';
const YT_CHANNELS = 'https://www.googleapis.com/youtube/v3/channels';

function ytEnv(kv) {
  return makeEnv({ GOOGLE_CLIENT_ID: 'cid.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'gs-secret', TRV_KV: fakeKV(kv) });
}

function form(init) {
  return new URLSearchParams(String(init.body));
}

test('connect returns google url', async () => {
  const env = ytEnv();
  const { status, body } = await call(req('POST', '/youtube/connect', { key: KEY }), env);
  assertEqual(status, 200);
  const u = new URL(body.authUrl);
  assertEqual(u.origin + u.pathname, YT_AUTH);
  assertEqual(u.searchParams.get('access_type'), 'offline');
  assertEqual(u.searchParams.get('prompt'), 'consent');
  assertEqual(u.searchParams.get('response_type'), 'code');
  assertEqual(u.searchParams.get('scope'), YT_SCOPES);
  assertEqual(u.searchParams.get('client_id'), 'cid.apps.googleusercontent.com');
  assertEqual(u.searchParams.get('redirect_uri'), WORKER + '/youtube/callback');
  const state = u.searchParams.get('state');
  assert(/^[0-9a-f]{64}$/.test(state), 'state is 32 random bytes in hex: ' + state);
  assert(env.TRV_KV.map.has('oauth_state:' + state), 'state stored in KV');
  assertEqual(JSON.parse(env.TRV_KV.map.get('__opts:oauth_state:' + state)).expirationTtl, 600);
});

test('callback with unknown state', async () => {
  const f = fakeFetch([]);
  const { status, res } = await call(req('GET', '/youtube/callback?code=c1&state=bogus', { origin: null }), ytEnv(), f);
  assertEqual(status, 400);
  assert(/text\/html/.test(res.headers.get('Content-Type')), 'html page');
  assertEqual(f.calls.length, 0, 'no call to Google');
});

test('callback stores refresh token', async () => {
  const env = ytEnv({ 'oauth_state:abc': '1' });
  const f = fakeFetch([[(u) => u === YT_TOKEN, () => jsonResponse(200, { refresh_token: 'rt-secret-xyz', access_token: 'at-1', expires_in: 3599 })]]);
  const { status, text } = await call(req('GET', '/youtube/callback?code=c1&state=abc', { origin: null }), env, f);
  assertEqual(status, 200);
  assertEqual(env.TRV_KV.map.get('yt_refresh_token'), 'rt-secret-xyz');
  assert(!env.TRV_KV.map.has('oauth_state:abc'), 'state deleted');
  assert(text.indexOf('rt-secret-xyz') < 0, 'refresh token not in the page');
  const p = form(f.calls[0].init);
  assertEqual(p.get('grant_type'), 'authorization_code');
  assertEqual(p.get('code'), 'c1');
  assertEqual(p.get('client_secret'), 'gs-secret');
  assertEqual(p.get('redirect_uri'), WORKER + '/youtube/callback');
});

test('token without connection', async () => {
  const { status, body } = await call(req('POST', '/youtube/token', { key: KEY }), ytEnv());
  assertEqual(status, 409);
  assertEqual(body.error, 'youtube_not_connected');
});

test('token refresh', async () => {
  const f = fakeFetch([[(u) => u === YT_TOKEN, () => jsonResponse(200, { access_token: 'at-1', expires_in: 3599 })]]);
  const { status, body } = await call(req('POST', '/youtube/token', { key: KEY }), ytEnv({ yt_refresh_token: 'rt-1' }), f);
  assertEqual(status, 200);
  assertEqual(body, { accessToken: 'at-1', expiresIn: 3599 });
  const p = form(f.calls[0].init);
  assertEqual(p.get('grant_type'), 'refresh_token');
  assertEqual(p.get('refresh_token'), 'rt-1');
});

test('token invalid_grant', async () => {
  const env = ytEnv({ yt_refresh_token: 'rt-1' });
  const f = fakeFetch([[(u) => u === YT_TOKEN, () => jsonResponse(400, { error: 'invalid_grant' })]]);
  const { status, body } = await call(req('POST', '/youtube/token', { key: KEY }), env, f);
  assertEqual(status, 409);
  assertEqual(body.error, 'youtube_reauth');
  assert(!env.TRV_KV.map.has('yt_refresh_token'), 'stale token deleted');
});

test('status shows channel title', async () => {
  const f = fakeFetch([
    [(u) => u === YT_TOKEN, () => jsonResponse(200, { access_token: 'at-1', expires_in: 3599 })],
    [(u) => u.indexOf(YT_CHANNELS) === 0, () => jsonResponse(200, { items: [{ snippet: { title: 'Canale Test' } }] })]
  ]);
  const { status, body } = await call(req('GET', '/status', { key: KEY }), ytEnv({ yt_refresh_token: 'rt-1' }), f);
  assertEqual(status, 200);
  assertEqual(body.youtube, { connected: true, channelTitle: 'Canale Test' });
});

/* ---------------- Task 4: TikTok through Zernio ---------------- */

const Z = 'https://zernio.com/api/v1';

function ttEnv(extra) {
  return makeEnv(Object.assign({ ZERNIO_API_KEY: 'zk-1', ZERNIO_TIKTOK_ACCOUNT_ID: 'acc-1' }, extra || {}));
}

const POST_INPUT = { mediaUrl: 'https://media.example/v.mp4', caption: 'Top 5 #shorts', draft: false, allowComment: true, allowDuet: true, allowStitch: true };

function zPost(status, entry) {
  return () => jsonResponse(status, { message: 'ok', post: { _id: 'p1', status: 'published', platforms: [Object.assign({ platform: 'tiktok' }, entry)] } });
}

test('presign forwards to zernio', async () => {
  const f = fakeFetch([[(u) => u === Z + '/media/presign', () => jsonResponse(200, { uploadUrl: 'https://up.example/x', publicUrl: 'https://pub.example/x', key: 'x', expiresIn: 3600 })]]);
  const { status, body } = await call(req('POST', '/tiktok/presign', { key: KEY, body: { filename: 'v.mp4', contentType: 'video/mp4', size: 1000 } }), ttEnv(), f);
  assertEqual(status, 200);
  assertEqual(body, { uploadUrl: 'https://up.example/x', publicUrl: 'https://pub.example/x' });
  assertEqual(f.calls[0].init.method, 'POST');
  assertEqual(f.calls[0].init.headers.Authorization, 'Bearer zk-1');
  assertEqual(JSON.parse(f.calls[0].init.body), { filename: 'v.mp4', contentType: 'video/mp4', size: 1000 });
});

test('presign rejects bad input', async () => {
  const f = fakeFetch([]);
  const a = await call(req('POST', '/tiktok/presign', { key: KEY, body: { filename: 'v.png', contentType: 'image/png', size: 10 } }), ttEnv(), f);
  const b = await call(req('POST', '/tiktok/presign', { key: KEY, body: { filename: 'v.mp4', contentType: 'video/mp4', size: 0 } }), ttEnv(), f);
  assertEqual([a.status, a.body.error, b.status, b.body.error], [400, 'bad_request', 400, 'bad_request']);
  assertEqual(f.calls.length, 0, 'no call to Zernio');
});

test('post body shape', async () => {
  const f = fakeFetch([[(u) => u === Z + '/posts', zPost(201, { status: 'published', platformPostUrl: 'https://www.tiktok.com/@x/video/1' })]]);
  await call(req('POST', '/tiktok/posts', { key: KEY, body: POST_INPUT }), ttEnv(), f);
  assertEqual(JSON.parse(f.calls[0].init.body), {
    content: 'Top 5 #shorts',
    mediaItems: [{ url: 'https://media.example/v.mp4', type: 'video' }],
    platforms: [{ platform: 'tiktok', accountId: 'acc-1' }],
    publishNow: true,
    tiktokSettings: {
      privacy_level: 'PUBLIC_TO_EVERYONE',
      allow_comment: true,
      allow_duet: true,
      allow_stitch: true,
      content_preview_confirmed: true,
      express_consent_given: true,
      commercialContentType: 'none',
      draft: false
    }
  });
});

test('post returns tiktok entry', async () => {
  const f = fakeFetch([[(u) => u === Z + '/posts', zPost(201, { status: 'published', platformPostUrl: 'https://www.tiktok.com/@x/video/1' })]]);
  const { status, body } = await call(req('POST', '/tiktok/posts', { key: KEY, body: POST_INPUT }), ttEnv(), f);
  assertEqual(status, 200);
  assertEqual(body, { postId: 'p1', status: 'published', url: 'https://www.tiktok.com/@x/video/1' });
});

test('post partial failure', async () => {
  const f = fakeFetch([[(u) => u === Z + '/posts', zPost(207, { status: 'failed', errorMessage: 'Video too short' })]]);
  const { status, body } = await call(req('POST', '/tiktok/posts', { key: KEY, body: POST_INPUT }), ttEnv(), f);
  assertEqual(status, 502);
  assertEqual(body, { error: 'upstream_error', message: 'Video too short' });
});

test('get post pending', async () => {
  const f = fakeFetch([[(u) => u === Z + '/posts/p1', () => jsonResponse(200, { post: { _id: 'p1', status: 'publishing', platforms: [{ platform: 'tiktok', status: 'uploading' }] } })]]);
  const { status, body } = await call(req('GET', '/tiktok/posts/p1', { key: KEY }), ttEnv(), f);
  assertEqual(status, 200);
  assertEqual(body, { status: 'uploading', url: null, error: null });
});

test('tiktok not configured', async () => {
  const f = fakeFetch([]);
  const { status, body } = await call(req('POST', '/tiktok/presign', { key: KEY, body: { filename: 'v.mp4', contentType: 'video/mp4', size: 1000 } }), makeEnv(), f);
  assertEqual(status, 409);
  assertEqual(body.error, 'tiktok_not_configured');
  assertEqual(f.calls.length, 0);
});

test('status shows tiktok username', async () => {
  const f = fakeFetch([[(u) => u === Z + '/accounts', () => jsonResponse(200, { accounts: [{ _id: 'other', platform: 'youtube', username: 'no' }, { _id: 'acc-1', platform: 'tiktok', username: 'tierix5' }] })]]);
  const { body } = await call(req('GET', '/status', { key: KEY }), ttEnv(), f);
  assertEqual(body.tiktok, { configured: true, username: 'tierix5' });
});
