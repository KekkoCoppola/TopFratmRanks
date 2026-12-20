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

/* ---------------- Task 6: TikTok uploader, publish orchestrator ---------------- */

function fakeJob(log, name, result) {
  return (blob, onProgress) => {
    log[name] = (log[name] || 0) + 1;
    onProgress && onProgress(0.5);
    if (result instanceof Error) return Promise.reject(result);
    return Promise.resolve(result || { url: 'https://example.com/' + name });
  };
}

function blobOf(text) { return new Blob([text], { type: 'video/mp4' }); }

test('runs both targets', async () => {
  const log = {};
  const r = await TRV.publisher.run(blobOf('a1'), ['youtube', 'tiktok'], { youtube: fakeJob(log, 'youtube'), tiktok: fakeJob(log, 'tiktok') }, () => {});
  assertEqual(r.youtube.state, 'done');
  assertEqual(r.tiktok.state, 'done');
  assertEqual(r.youtube.url, 'https://example.com/youtube');
});

test('failure isolated', async () => {
  const log = {};
  const r = await TRV.publisher.run(blobOf('a2'), ['youtube', 'tiktok'], { youtube: fakeJob(log, 'youtube'), tiktok: fakeJob(log, 'tiktok', new Error('Video too short')) }, () => {});
  assertEqual(r.youtube.state, 'done');
  assertEqual(r.tiktok.state, 'failed');
  assertEqual(r.tiktok.error, 'Video too short');
});

test('retry skips done', async () => {
  const log = {};
  const blob = blobOf('a3');
  let fail = true;
  const tiktok = (b, p) => { log.tiktok = (log.tiktok || 0) + 1; return fail ? Promise.reject(new Error('x')) : Promise.resolve({ url: 'u' }); };
  const jobs = { youtube: fakeJob(log, 'youtube'), tiktok };
  await TRV.publisher.run(blob, ['youtube', 'tiktok'], jobs, () => {});
  assertEqual(TRV.publisher.failedTargets(blob), ['tiktok']);
  fail = false;
  const r = await TRV.publisher.run(blob, ['youtube', 'tiktok'], jobs, () => {});
  assertEqual([log.youtube, log.tiktok], [1, 2]);
  assertEqual([r.youtube.state, r.tiktok.state], ['done', 'done']);
});

test('new blob resets', async () => {
  const log = {};
  const jobs = { youtube: fakeJob(log, 'youtube') };
  await TRV.publisher.run(blobOf('a4'), ['youtube'], jobs, () => {});
  await TRV.publisher.run(blobOf('a5'), ['youtube'], jobs, () => {});
  assertEqual(log.youtube, 2);
});

test('double click is busy', async () => {
  const log = {};
  const blob = blobOf('a6');
  const jobs = { youtube: fakeJob(log, 'youtube'), tiktok: fakeJob(log, 'tiktok') };
  const first = TRV.publisher.run(blob, ['youtube', 'tiktok'], jobs, () => {});
  assert(TRV.publisher.isRunning(), 'running after first call');
  let err = null;
  try { await TRV.publisher.run(blob, ['youtube', 'tiktok'], jobs, () => {}); } catch (e) { err = e; }
  await first;
  assert(err && err.code === 'busy', 'second run rejects busy');
  assertEqual([log.youtube, log.tiktok], [1, 1]);
  assertEqual(TRV.publisher.isRunning(), false);
});

// Stubs TRV.publishApi TikTok calls and the upload PUT for one test.
async function withTikTok(stubs, fn) {
  const api = TRV.publishApi;
  const saved = { presign: api.tiktokPresign, create: api.tiktokCreatePost, get: api.tiktokGetPost, put: TRV.tiktok._put, ms: TRV.tiktok._pollMs, max: TRV.tiktok._pollMaxMs };
  const calls = { create: [], put: [] };
  api.tiktokPresign = async () => ({ uploadUrl: 'https://up.example/x', publicUrl: 'https://pub.example/x' });
  TRV.tiktok._put = async (url, blob, headers) => { calls.put.push({ url, headers }); };
  api.tiktokCreatePost = async (input) => { calls.create.push(input); return stubs.create; };
  api.tiktokGetPost = async () => stubs.get;
  TRV.tiktok._pollMs = 5;
  TRV.tiktok._pollMaxMs = 40;
  try { await fn(calls); } finally {
    api.tiktokPresign = saved.presign; api.tiktokCreatePost = saved.create; api.tiktokGetPost = saved.get;
    TRV.tiktok._put = saved.put; TRV.tiktok._pollMs = saved.ms; TRV.tiktok._pollMaxMs = saved.max;
  }
}

const TT_META = { caption: 'Top 5', draft: false, allowComment: true, allowDuet: true, allowStitch: true };

test('tiktok pending after wait', async () => {
  await withTikTok({ create: { postId: 'p1', status: 'pending', url: null }, get: { status: 'uploading', url: null, error: null } }, async (calls) => {
    const r = await TRV.tiktok.upload(blobOf('t1'), TT_META, () => {});
    assertEqual(r, { postId: 'p1', url: null, pending: true });
    assertEqual(calls.put[0].url, 'https://up.example/x');
    assertEqual(calls.put[0].headers['Content-Type'], 'video/mp4');
    assertEqual(calls.create[0], Object.assign({ mediaUrl: 'https://pub.example/x' }, TT_META));
  });
});

test('tiktok failed status', async () => {
  await withTikTok({ create: { postId: 'p2', status: 'pending', url: null }, get: { status: 'failed', url: null, error: 'Video too short' } }, async () => {
    let err = null;
    try { await TRV.tiktok.upload(blobOf('t2'), TT_META, () => {}); } catch (e) { err = e; }
    assert(err, 'rejects');
    assertEqual(err.message, 'Video too short');
  });
});

/* ---------------- Final review fixes ---------------- */

test('retry uses the published blob', async () => {
  const log = {};
  const blobA = blobOf('r1');
  let fail = true;
  let seen = null;
  const jobs = {
    youtube: fakeJob(log, 'youtube'),
    tiktok: (b) => { log.tiktok = (log.tiktok || 0) + 1; seen = b; return fail ? Promise.reject(new Error('x')) : Promise.resolve({ url: 'https://www.tiktok.com/@x/video/1' }); }
  };
  await TRV.publisher.run(blobA, ['youtube', 'tiktok'], jobs, () => {});
  fail = false;
  const r = await TRV.publisher.retry(jobs, () => {});
  assertEqual([log.youtube, log.tiktok], [1, 2]);
  assert(seen === blobA, 'retry sends the blob that was published');
  assertEqual(r.tiktok.state, 'done');
});

test('retry while running is busy', async () => {
  const log = {};
  const first = TRV.publisher.run(blobOf('r2'), ['youtube'], { youtube: fakeJob(log, 'youtube') }, () => {});
  let err = null;
  try { await TRV.publisher.retry({ youtube: fakeJob(log, 'youtube') }, () => {}); } catch (e) { err = e; }
  await first;
  assert(err && err.code === 'busy', 'retry rejects busy');
  assertEqual(log.youtube, 1);
});

test('tiktok poll error keeps waiting', async () => {
  await withTikTok({ create: { postId: 'p3', status: 'pending', url: null }, get: null }, async () => {
    TRV.publishApi.tiktokGetPost = async () => { const e = new Error('blip'); e.code = 'unreachable'; throw e; };
    const r = await TRV.tiktok.upload(blobOf('t3'), TT_META, () => {});
    assertEqual(r, { postId: 'p3', url: null, pending: true });
  });
});

test('tiktok cancelled status fails', async () => {
  await withTikTok({ create: { postId: 'p4', status: 'pending', url: null }, get: { status: 'cancelled', url: null, error: null } }, async () => {
    let err = null;
    try { await TRV.tiktok.upload(blobOf('t4'), TT_META, () => {}); } catch (e) { err = e; }
    assert(err, 'cancelled is final');
  });
});

test('only https links', async () => {
  assertEqual(TRV.publishApi.safeLink('javascript:alert(1)'), null);
  assertEqual(TRV.publishApi.safeLink('http://example.com/x'), null);
  assertEqual(TRV.publishApi.safeLink(' https://www.youtube.com/watch?v=abc '), 'https://www.youtube.com/watch?v=abc');
  assertEqual(TRV.publishApi.safeLink(null), null);
});
