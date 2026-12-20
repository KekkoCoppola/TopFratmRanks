// Minimal in-browser test harness (no Node on the dev machine).
// Pages print one line per test into <pre id="out">, then a `RESULT:` line that
// Edge headless --dump-dom output is grepped for.
const tests = [];

export function test(name, fn) {
  tests.push({ name, fn });
}

export function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

export function assertEqual(actual, expected, msg) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error((msg ? msg + ': ' : '') + 'expected ' + e + ', got ' + a);
}

export function report(line) {
  const out = document.getElementById('out');
  out.textContent += line + '\n';
}

export async function run() {
  const failed = [];
  for (const t of tests) {
    try {
      await t.fn();
      report('ok   ' + t.name);
    } catch (e) {
      failed.push(t.name);
      report('FAIL ' + t.name + ' — ' + (e && e.message ? e.message : e));
    }
  }
  const line = failed.length
    ? 'RESULT: FAIL (' + failed.length + ' of ' + tests.length + ') ' + failed.join(' | ')
    : 'RESULT: ALL PASS (' + tests.length + ')';
  report(line);
  document.title = line;
}
