// Publishing UI: settings in the Publishing section, one-click Publish button and
// the inline result under it. Publish generates the video without downloading it
// and sends it to the chosen platforms through TRV.publisher.
// Consumes TRV.publishApi, TRV.youtube, TRV.tiktok, TRV.publisher, TRV.runGenerate.
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var t = function (k, p) { return TRV.t(k, p); };

  var keyInput = $('pub-key');
  var statusLine = $('pub-status');
  var connectBtn = $('btn-yt-connect');
  var toYouTube = $('pub-to-youtube');
  var toTikTok = $('pub-to-tiktok');
  var ytTitle = $('yt-title');
  var ytDesc = $('yt-desc');
  var ytPrivacy = $('yt-privacy');
  var ttCaption = $('tt-caption');
  var ttMode = $('tt-mode');
  var ttComments = $('tt-comments');
  var ttDuet = $('tt-duet');
  var ttStitch = $('tt-stitch');
  var ttConsent = $('tt-consent');
  var publishBtn = $('btn-publish');
  var publishBtnLabel = $('btn-publish-label');
  var resultBox = $('publish-result');
  var retryBtn = $('btn-publish-retry');

  var NAMES = { youtube: 'YouTube', tiktok: 'TikTok' };

  // Publishing switched off in config.js: shown as "coming soon", nothing to click
  var available = !!(window.TRV_CONFIG && TRV_CONFIG.publishing);
  $('publish-settings').hidden = !available;
  $('youtube-soon').hidden = available;
  $('tiktok-soon').hidden = available;
  $('publish-soon').hidden = available;

  /* ---------- saved settings ---------- */
  function load(key, fallback) {
    try { var v = localStorage.getItem(key); return v === null ? fallback : v; } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function bindText(el, key, fallback) {
    el.value = load(key, fallback);
    el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', function () { save(key, el.value); });
  }
  function bindCheck(el, key) {
    el.checked = load(key, '1') === '1';
    el.addEventListener('change', function () { save(key, el.checked ? '1' : '0'); });
  }

  keyInput.value = TRV.publishApi.getKey();
  bindText(ytTitle, 'trv_yt_title', '');
  bindText(ytDesc, 'trv_yt_desc', '#Shorts');
  bindText(ytPrivacy, 'trv_yt_privacy', 'public');
  bindText(ttCaption, 'trv_tt_caption', '');
  bindText(ttMode, 'trv_tt_mode', 'public');
  bindCheck(toYouTube, 'trv_pub_to_youtube');
  bindCheck(toTikTok, 'trv_pub_to_tiktok');
  bindCheck(ttComments, 'trv_tt_comments');
  bindCheck(ttDuet, 'trv_tt_duet');
  bindCheck(ttStitch, 'trv_tt_stitch');
  // the TikTok consent is asked every visit: never saved

  function effectiveTitle() {
    var s = ytTitle.value.trim();
    if (!s) s = (TRV.state.title.text.trim() || 'My Ranking') + ' #Shorts';
    return s.replace(/[<>]/g, '').slice(0, 100);
  }

  function effectiveCaption() {
    return ttCaption.value.trim() || effectiveTitle();
  }

  function targets() {
    var out = [];
    if (toYouTube.checked) out.push('youtube');
    if (toTikTok.checked) out.push('tiktok');
    return out;
  }

  function renderFieldGroups() {
    $('yt-fields').hidden = !toYouTube.checked;
    $('tt-fields').hidden = !toTikTok.checked;
    ttCaption.placeholder = effectiveTitle();
  }

  /* ---------- server status ---------- */
  var lastStatus = null;      // {youtube:{connected,channelTitle}, tiktok:{configured,username}}
  var statusError = null;     // Error from the last status() call
  var statusTimer = null;

  function renderStatus() {
    connectBtn.hidden = true;
    if (!(TRV_CONFIG.publishServer || '').trim()) { statusLine.textContent = t('pubStatusNoServer'); return; }
    if (!TRV.publishApi.getKey()) { statusLine.textContent = t('pubStatusNoKey'); return; }
    if (statusError) { statusLine.textContent = statusError.message; return; }
    if (!lastStatus) { statusLine.textContent = t('pubStatusChecking'); return; }
    var yt = lastStatus.youtube || {};
    var tt = lastStatus.tiktok || {};
    statusLine.textContent = t('pubStatusLine', {
      y: yt.connected ? (yt.channelTitle || t('connected')) : t('notConnected'),
      k: tt.configured ? (tt.username ? '@' + tt.username : t('connected')) : t('notConfigured')
    });
    connectBtn.hidden = false;
    connectBtn.textContent = t(yt.connected ? 'reconnectYouTube' : 'connectYouTube');
  }

  function refreshStatus() {
    lastStatus = null;
    statusError = null;
    renderStatus();
    if (!TRV.publishApi.isConfigured()) return;
    TRV.publishApi.status().then(function (s) {
      lastStatus = s;
    }, function (err) {
      statusError = err;
    }).then(renderStatus);
  }

  // 'change' too: scripted fills (agents) may fire only one of the two
  function onKeyEdit() {
    if (keyInput.value.trim() === TRV.publishApi.getKey()) return;
    TRV.publishApi.setKey(keyInput.value);
    updatePublishButton();
    clearTimeout(statusTimer);
    statusTimer = setTimeout(refreshStatus, 600);
  }
  keyInput.addEventListener('input', onKeyEdit);
  keyInput.addEventListener('change', onKeyEdit);

  // Coming back from the Google tab: show the new connection
  window.addEventListener('focus', function () {
    if (available && TRV.publishApi.isConfigured()) refreshStatus();
  });

  connectBtn.addEventListener('click', function () {
    // open the tab now (inside the click) so popup blockers let it through
    var tab = window.open('about:blank', '_blank');
    TRV.publishApi.youtubeConnectUrl().then(function (url) {
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.href = url;
      }
      statusLine.textContent = t('ytConnectOpened');
    }, function (err) {
      if (tab) tab.close();
      statusLine.textContent = err.message;
    });
  });

  /* ---------- result lines ---------- */
  var results = {};           // target -> {state, pct, url, error, pending}
  var publishing = false;     // from the click until the last platform answers
  var generating = false;     // generating the video for Publish

  function lineText(target, r) {
    var p = NAMES[target];
    if (r.state === 'running') return t('statusUploadingPct', { p: p, n: Math.round((r.pct || 0) * 100) });
    if (r.state === 'waiting') return t('statusWaiting', { p: p });
    if (r.state === 'failed') return t('statusFailedTarget', { p: p, m: r.error || '' });
    if (r.pending) return t('statusTikTokPending');
    return t('statusPublished', { p: p });
  }

  function renderResults() {
    resultBox.textContent = '';
    Object.keys(results).forEach(function (target) {
      var r = results[target];
      var line = document.createElement('p');
      line.className = 'ss-note' + (r.state === 'failed' ? ' ss-note--error' : '');
      line.textContent = lineText(target, r);
      var url = r.state === 'done' ? TRV.publishApi.safeLink(r.url) : null;
      if (url) {
        // the address itself is the link text: an agent reading the page gets it
        line.appendChild(document.createTextNode(': '));
        var a = document.createElement('a');
        a.className = 'ss-link';
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = url;
        line.appendChild(a);
      }
      resultBox.appendChild(line);
    });
    retryBtn.hidden = publishing || generating || TRV.publisher.failedTargets().length === 0;
  }

  /* ---------- publish ---------- */
  function missingReason() {
    if (!available) return 'publishTitleSoon';
    if (!TRV.publishApi.isConfigured()) return 'publishTitleSetup';
    if (!targets().length) return 'publishTitleNoTarget';
    if (TRV.loadedClipCount() < 1) return 'publishTitleNoClip';
    if (toTikTok.checked && !ttConsent.checked) return 'publishTitleConsent';
    if (publishing || generating || (TRV.isGenerating && TRV.isGenerating())) return 'publishTitleBusy';
    return null;
  }

  function updatePublishButton() {
    var reason = missingReason();
    publishBtn.disabled = !!reason;
    publishBtnLabel.textContent = t(generating ? 'generating' : publishing ? 'publishing' : 'publish');
    publishBtn.title = t(reason || 'publishTitleGenerate');
  }

  function jobs() {
    return {
      youtube: function (blob, onProgress) {
        return TRV.youtube.upload(blob, {
          title: effectiveTitle(),
          description: ytDesc.value,
          privacyStatus: ytPrivacy.value
        }, function (p) { onProgress(p.pct || 0); });
      },
      tiktok: function (blob, onProgress) {
        return TRV.tiktok.upload(blob, {
          caption: effectiveCaption(),
          draft: ttMode.value === 'draft',
          allowComment: ttComments.checked,
          allowDuet: ttDuet.checked,
          allowStitch: ttStitch.checked
        }, function (p) { onProgress(p.pct || 0); });
      }
    };
  }

  function onUpdate(target, r) {
    results[target] = r;
    renderResults();
  }

  // Runs one publish (start() -> publisher promise). If another run is already
  // going (busy), nothing changes here: that run owns the lines and the flags.
  function track(start, waitingFor) {
    if (publishing) return Promise.resolve();
    publishing = true;
    waitingFor.forEach(function (target) {
      if (!results[target] || results[target].state !== 'done') results[target] = { state: 'waiting' };
    });
    renderResults();
    updatePublishButton();
    return start().then(function (out) {
      Object.keys(out).forEach(function (k) { results[k] = out[k]; });
      return true;
    }, function (err) {
      if (err && err.code === 'busy') return false;
      console.error(err);
      return true;
    }).then(function (mine) {
      if (!mine) return;
      publishing = false;
      renderResults();
      updatePublishButton();
    });
  }

  // Sends blob to the chosen platforms; platforms already done for it are skipped.
  function send(blob) {
    var list = targets();
    return track(function () { return TRV.publisher.run(blob, list, jobs(), onUpdate); }, list);
  }

  // Publish always renders the current ranking: a video generated before later
  // edits would be out of date. Retry re-sends the same video.
  publishBtn.addEventListener('click', function () {
    if (publishBtn.disabled) return;
    generating = true;
    results = {};
    renderResults();
    updatePublishButton();
    TRV.runGenerate({ download: false }).then(function () {
      generating = false;
      return send(TRV.lastExport.blob);
    }, function () {
      generating = false;
      renderResults();
      updatePublishButton(); // failure is already shown in the Generate progress area
    });
  });

  // Retry re-sends the video that was published (not a newer one from Generate)
  // to the platforms that failed.
  retryBtn.addEventListener('click', function () {
    if (publishing || generating) return;
    track(function () { return TRV.publisher.retry(jobs(), onUpdate); }, TRV.publisher.failedTargets());
  });

  /* ---------- wiring ---------- */
  [toYouTube, toTikTok].forEach(function (el) {
    el.addEventListener('change', function () { renderFieldGroups(); updatePublishButton(); });
  });
  ttConsent.addEventListener('change', updatePublishButton);
  ytTitle.addEventListener('input', renderFieldGroups);

  TRV.onChange(function () {
    ttCaption.placeholder = effectiveTitle();
    updatePublishButton();
  });

  // Language switch: re-render what this file builds in JS
  TRV.onLang(function () {
    // status errors are translated when they arrive: ask again in the new language
    if (statusError) refreshStatus(); else renderStatus();
    renderResults();
    updatePublishButton();
  });

  renderFieldGroups();
  renderResults();
  updatePublishButton();
  if (available) refreshStatus();
})();
