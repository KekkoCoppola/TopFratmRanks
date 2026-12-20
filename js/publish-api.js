// Client for the publish server (Cloudflare Worker, see worker/). The server keeps
// every secret; the browser holds only the publish key (localStorage) and short
// YouTube access tokens. Load after config.js and strings.js.
(function () {
  'use strict';

  var KEY_STORAGE = 'trv_publish_key';

  // Server error code -> strings.js key
  var MESSAGES = {
    bad_key: 'errBadKey',
    origin_not_allowed: 'errUnreachable',
    unreachable: 'errUnreachable',
    youtube_not_connected: 'errYouTubeNotConnected',
    youtube_reauth: 'errYouTubeReauth',
    tiktok_not_configured: 'errTikTokNotConfigured',
    too_large: 'errTooLarge'
  };

  function getKey() {
    var k = '';
    try { k = localStorage.getItem(KEY_STORAGE) || ''; } catch (e) {}
    return k.trim();
  }

  function setKey(k) {
    try { localStorage.setItem(KEY_STORAGE, String(k || '').trim()); } catch (e) {}
  }

  function server() {
    var s = (window.TRV_CONFIG && TRV_CONFIG.publishServer) || '';
    return String(s).replace(/\/+$/, '');
  }

  function isConfigured() {
    return !!server() && !!getKey();
  }

  function apiError(code, detail) {
    var key = MESSAGES[code];
    var e = new Error(key ? TRV.t(key) : TRV.t('errUpstream', { m: detail || code || '?' }));
    e.code = code || 'upstream_error';
    return e;
  }

  // request('GET', '/status') -> Promise<json>; rejects with Error{code}
  function request(method, path, body) {
    if (!server()) return Promise.reject(apiError('unreachable'));
    var headers = { 'X-Publish-Key': getKey() };
    var init = { method: method, headers: headers };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    var p;
    try { p = Promise.resolve(fetch(server() + path, init)); } catch (e) { p = Promise.reject(e); }
    return p.then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw apiError(j.error || ('http_' + r.status), j.message);
        return j;
      });
    }, function () {
      // fetch rejects (network down, CORS refused, wrong server URL)
      throw apiError('unreachable');
    });
  }

  // Links from YouTube/Zernio go into the page: only plain https ones, never
  // javascript: or other schemes (the publish key sits in this origin's storage).
  function safeLink(url) {
    var s = String(url || '').trim();
    return /^https:\/\/[^\s]+$/i.test(s) ? s : null;
  }

  TRV.publishApi = {
    safeLink: safeLink,
    getKey: getKey,
    setKey: setKey,
    isConfigured: isConfigured,
    status: function () { return request('GET', '/status'); },
    youtubeConnectUrl: function () {
      return request('POST', '/youtube/connect').then(function (j) { return j.authUrl; });
    },
    youtubeToken: function () { return request('POST', '/youtube/token'); },
    tiktokPresign: function (input) { return request('POST', '/tiktok/presign', input); },
    tiktokCreatePost: function (input) { return request('POST', '/tiktok/posts', input); },
    tiktokGetPost: function (id) { return request('GET', '/tiktok/posts/' + encodeURIComponent(id)); }
  };
})();
