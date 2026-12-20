// YouTube upload — Google side. The publish server (TRV.publishApi) keeps the
// refresh token and hands out short access tokens; the browser uploads straight
// to Google with the resumable protocol and XHR progress (multipart fallback).
// Load after publish-api.js.
(function () {
  'use strict';

  var accessToken = null;
  var expiresAt = 0;          // ms epoch

  // Fresh token from the server, reused while it has over a minute left.
  function ensureToken(force) {
    if (!force && accessToken && Date.now() < expiresAt - 60000) return Promise.resolve();
    return TRV.publishApi.youtubeToken().then(function (t) {
      accessToken = t.accessToken;
      expiresAt = Date.now() + (t.expiresIn ? t.expiresIn * 1000 : 3300000);
    });
  }

  function httpError(status, body) {
    var reason = body && body.error && body.error.errors && body.error.errors[0] && body.error.errors[0].reason;
    var msg = (body && body.error && body.error.message) || ('HTTP ' + status);
    var e = new Error(msg);
    e.status = status;
    e.reason = reason;
    if (status === 403 && /quota/i.test(reason || msg)) {
      e.message = TRV.t('errQuota');
      e.quota = true;
    }
    return e;
  }

  /* ---------------- upload ---------------- */

  function buildMetadata(meta) {
    return {
      snippet: {
        title: meta.title,
        description: meta.description || '',
        categoryId: '24' // Entertainment
      },
      status: {
        privacyStatus: meta.privacyStatus || 'public',
        selfDeclaredMadeForKids: false
      }
    };
  }

  function xhrPut(url, blob, headers, onPct) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('PUT', url);
      Object.keys(headers || {}).forEach(function (k) { xhr.setRequestHeader(k, headers[k]); });
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onPct) onPct(e.loaded / e.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)); }
          catch (e) { reject(new Error(TRV.t('errUploadResponse'))); }
        } else {
          var body = null;
          try { body = JSON.parse(xhr.responseText); } catch (e) {}
          reject(httpError(xhr.status, body));
        }
      };
      xhr.onerror = function () { reject(new Error(TRV.t('errNetwork'))); };
      xhr.send(blob);
    });
  }

  // Multipart fallback: metadata + media in a single XHR request.
  function uploadMultipart(blob, meta, onPct) {
    var boundary = 'trv' + Date.now();
    var head = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
               JSON.stringify(buildMetadata(meta)) + '\r\n' +
               '--' + boundary + '\r\nContent-Type: video/mp4\r\n\r\n';
    var tail = '\r\n--' + boundary + '--';
    var body = new Blob([head, blob, tail]);
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('POST', 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=multipart&part=snippet,status');
      xhr.setRequestHeader('Authorization', 'Bearer ' + accessToken);
      xhr.setRequestHeader('Content-Type', 'multipart/related; boundary=' + boundary);
      xhr.upload.onprogress = function (e) {
        if (e.lengthComputable && onPct) onPct(e.loaded / e.total);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          try { resolve(JSON.parse(xhr.responseText)); }
          catch (e) { reject(new Error(TRV.t('errUploadResponse'))); }
        } else {
          var b = null;
          try { b = JSON.parse(xhr.responseText); } catch (e) {}
          reject(httpError(xhr.status, b));
        }
      };
      xhr.onerror = function () { reject(new Error(TRV.t('errNetwork'))); };
      xhr.send(body);
    });
  }

  function doUpload(blob, meta, onProgress) {
    onProgress({ stage: TRV.t('startingUpload'), pct: 0 });
    // 1) resumable session
    return fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Length': String(blob.size),
        'X-Upload-Content-Type': 'video/mp4'
      },
      body: JSON.stringify(buildMetadata(meta))
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (j) { throw httpError(r.status, j); });
      var loc = r.headers.get('Location') || r.headers.get('location');
      if (!loc) {
        // CORS did not expose the session URL — single-request fallback.
        onProgress({ stage: TRV.t('uploading'), pct: 0 });
        return uploadMultipart(blob, meta, function (p) {
          onProgress({ stage: TRV.t('uploadingPct', { p: Math.round(p * 100) }), pct: p });
        });
      }
      // 2) upload the bytes
      return xhrPut(loc, blob, { 'Content-Type': 'video/mp4' }, function (p) {
        onProgress({ stage: TRV.t('uploadingPct', { p: Math.round(p * 100) }), pct: p });
      });
    }).then(function (json) {
      if (!json || !json.id) throw new Error(TRV.t('errNoVideoId'));
      return { videoId: json.id, url: 'https://www.youtube.com/watch?v=' + json.id };
    });
  }

  // upload(blob, meta, onProgress) -> Promise<{videoId, url}>
  // On 401 asks the server for a new token and retries once.
  function upload(blob, meta, onProgress) {
    onProgress = onProgress || function () {};
    return ensureToken(false).then(function () {
      return doUpload(blob, meta, onProgress).catch(function (err) {
        if (err && err.status === 401) {
          onProgress({ stage: TRV.t('sessionExpired'), pct: 0 });
          return ensureToken(true).then(function () { return doUpload(blob, meta, onProgress); });
        }
        throw err;
      });
    });
  }

  TRV.youtube = { upload: upload };
})();
