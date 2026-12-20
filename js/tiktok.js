// TikTok upload through the publish server (Zernio behind it). The browser asks
// the server for an upload URL, PUTs the video there, then the server creates the
// post. TikTok can take a while to publish: if no link shows up within the wait,
// the result is pending (sent, still publishing), not an error.
// Load after publish-api.js.
(function () {
  'use strict';

  // The video goes straight to Zernio's upload URL (its storage must allow CORS from
  // this site). If it ever doesn't, the fallback is a Worker route that forwards it.

  function xhrPut(url, blob, headers, onPct) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      Object.keys(headers || {}).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onPct) onPct(e.loaded / e.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(TRV.t('errUpstream', { m: 'upload HTTP ' + xhr.status })));
      };
      xhr.onerror = function () { reject(new Error(TRV.t('errUnreachable'))); };
      xhr.send(blob);
    });
  }

  function wait(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  var FINAL_FAILURES = ['failed', 'cancelled'];

  // Polls the post until it has a link, fails, or the wait runs out. The post
  // already exists here: a poll that errors (network, Zernio busy) is not a
  // failure, or Retry would create a second post. It just keeps waiting.
  function poll(postId, started) {
    var api = TRV.tiktok;
    return wait(api._pollMs).then(function () {
      return TRV.publishApi.tiktokGetPost(postId).then(null, function () { return null; });
    }).then(function (s) {
      if (s && FINAL_FAILURES.indexOf(s.status) >= 0) throw new Error(s.error || TRV.t('statusFailed'));
      if (s && s.url) return { postId: postId, url: s.url, pending: false };
      if (Date.now() - started + api._pollMs > api._pollMaxMs) return { postId: postId, url: null, pending: true };
      return poll(postId, started);
    });
  }

  // upload(blob, meta, onProgress) -> Promise<{postId, url, pending}>
  // meta = {caption, draft, allowComment, allowDuet, allowStitch}
  function upload(blob, meta, onProgress) {
    onProgress = onProgress || function () {};
    var type = blob.type || 'video/mp4';
    var filename = 'topfratmranks' + (type === 'video/webm' ? '.webm' : '.mp4');
    onProgress({ stage: TRV.t('startingUpload'), pct: 0 });
    return TRV.publishApi.tiktokPresign({ filename: filename, contentType: type, size: blob.size }).then(function (p) {
      var onPct = function (x) { onProgress({ stage: TRV.t('uploadingPct', { p: Math.round(x * 100) }), pct: x }); };
      return TRV.tiktok._put(p.uploadUrl, blob, { 'Content-Type': type }, onPct).then(function () { return p.publicUrl; });
    }).then(function (mediaUrl) {
      onProgress({ stage: TRV.t('statusTikTokSending'), pct: 1 });
      return TRV.publishApi.tiktokCreatePost({
        mediaUrl: mediaUrl,
        caption: meta.caption || '',
        draft: !!meta.draft,
        allowComment: meta.allowComment !== false,
        allowDuet: meta.allowDuet !== false,
        allowStitch: meta.allowStitch !== false
      });
    }).then(function (post) {
      if (post.url) return { postId: post.postId, url: post.url, pending: false };
      return poll(post.postId, Date.now());
    });
  }

  TRV.tiktok = {
    upload: upload,
    _put: xhrPut,          // replaced in tests
    _pollMs: 10000,
    _pollMaxMs: 120000
  };
})();
