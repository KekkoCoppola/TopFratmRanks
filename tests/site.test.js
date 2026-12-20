import { test, assert, assertEqual } from './harness.js';

const SERVER = 'https://trv-publish.example.workers.dev';

// Replaces window.fetch for one test; returns the recorded calls.
async function withFetch(impl, fn) {
  const real = window.fetch;
  const calls = [];
  window.fetch = async (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    return impl(String(url), init || {});
  };
  try { await fn(calls); } finally { window.fetch = real; }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setup(key) {
  window.TRV_CONFIG.publishServer = SERVER;
  TRV.publishApi.setKey(key === undefined ? 'secret-key' : key);
}

/* ---------------- Task 5: publish server client, YouTube via server ---------------- */

test('key is trimmed', async () => {
  TRV.publishApi.setKey('  abc\n');
  assertEqual(TRV.publishApi.getKey(), 'abc');
});

test('not configured without key', async () => {
  setup('');
  assertEqual(TRV.publishApi.isConfigured(), false);
  setup('k');
  assertEqual(TRV.publishApi.isConfigured(), true);
});

test('sends key header', async () => {
  setup('secret-key');
  await withFetch(() => jsonResponse(200, { youtube: {}, tiktok: {} }), async (calls) => {
    await TRV.publishApi.status();
    assertEqual(calls[0].url, SERVER + '/status');
    assertEqual(calls[0].init.headers['X-Publish-Key'], 'secret-key');
  });
});

test('bad key message', async () => {
  setup('wrong');
  await withFetch(() => jsonResponse(401, { error: 'bad_key', message: 'bad_key' }), async () => {
    let err = null;
    try { await TRV.publishApi.status(); } catch (e) { err = e; }
    assert(err, 'rejects');
    assertEqual(err.code, 'bad_key');
    assertEqual(err.message, TRV.t('errBadKey'));
  });
});

test('unreachable message', async () => {
  setup();
  await withFetch(() => { throw new TypeError('Failed to fetch'); }, async () => {
    let err = null;
    try { await TRV.publishApi.status(); } catch (e) { err = e; }
    assert(err, 'rejects');
    assertEqual(err.code, 'unreachable');
    assert(/dominio/.test(err.message) && /ALLOWED_ORIGINS/.test(err.message), 'mentions the domain: ' + err.message);
  });
});

test('youtube upload uses server token', async () => {
  setup();
  const realToken = TRV.publishApi.youtubeToken;
  TRV.publishApi.youtubeToken = async () => ({ accessToken: 'at-9', expiresIn: 3600 });
  try {
    await withFetch(() => jsonResponse(403, { error: { message: 'stop here' } }), async (calls) => {
      try { await TRV.youtube.upload(new Blob(['x'], { type: 'video/mp4' }), { title: 't', description: '', privacyStatus: 'private' }); } catch (e) { /* expected: stub answers 403 */ }
      const resumable = calls.find((c) => /uploadType=resumable/.test(c.url));
      assert(resumable, 'resumable POST was sent');
      assertEqual(resumable.init.headers.Authorization, 'Bearer at-9');
    });
  } finally {
    TRV.publishApi.youtubeToken = realToken;
  }
});
