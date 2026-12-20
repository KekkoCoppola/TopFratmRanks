// One-shot publish orchestrator: runs the upload jobs for the chosen platforms one
// after the other (YouTube first), keeps each platform's result per video so a
// retry only redoes what failed, and refuses a second run while one is going
// (double click on Publish).
(function () {
  'use strict';

  var ORDER = ['youtube', 'tiktok'];
  var running = false;
  var lastBlob = null;
  var results = {};       // target -> {state, url, error, pending}

  function resetFor(blob) {
    if (blob !== lastBlob) {
      lastBlob = blob;
      results = {};
    }
  }

  // run(blob, targets, jobs, onUpdate) -> Promise<results>
  // jobs[target](blob, onProgress) -> Promise<{url, pending?}>
  // onUpdate(target, {state: 'running'|'done'|'failed', pct, url, error, pending})
  function run(blob, targets, jobs, onUpdate) {
    if (running) {
      var busy = new Error('busy');
      busy.code = 'busy';
      return Promise.reject(busy);
    }
    running = true;
    onUpdate = onUpdate || function () {};
    resetFor(blob);
    var todo = ORDER.filter(function (t) {
      return targets.indexOf(t) >= 0 && !(results[t] && results[t].state === 'done');
    });

    var chain = Promise.resolve();
    todo.forEach(function (target) {
      chain = chain.then(function () {
        onUpdate(target, { state: 'running', pct: 0 });
        return Promise.resolve().then(function () {
          return jobs[target](blob, function (p) {
            onUpdate(target, { state: 'running', pct: typeof p === 'number' ? p : (p && p.pct) || 0, stage: p && p.stage });
          });
        }).then(function (res) {
          results[target] = { state: 'done', url: (res && res.url) || null, error: null, pending: !!(res && res.pending) };
        }, function (err) {
          results[target] = { state: 'failed', url: null, error: (err && err.message) || String(err), pending: false };
        }).then(function () {
          onUpdate(target, results[target]);
        });
      });
    });

    return chain.then(function () {
      running = false;
      var out = {};
      targets.forEach(function (t) { if (results[t]) out[t] = results[t]; });
      return out;
    }, function (err) {
      running = false;
      throw err;
    });
  }

  // failedTargets(blob?) — without blob: the video of the last run
  function failedTargets(blob) {
    if (blob !== undefined && blob !== lastBlob) return [];
    return ORDER.filter(function (t) { return results[t] && results[t].state === 'failed'; });
  }

  // Re-sends the video of the last run to the platforms that failed, whatever
  // was generated since: a newer video must not reach only some platforms.
  function retry(jobs, onUpdate) {
    if (!lastBlob) return Promise.resolve({});
    return run(lastBlob, failedTargets(), jobs, onUpdate);
  }

  TRV.publisher = {
    run: run,
    retry: retry,
    isRunning: function () { return running; },
    failedTargets: failedTargets
  };
})();
