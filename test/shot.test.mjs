// scripts/shot.mjs: the real page in a headless browser, and pictures of it.
//
// It needs Chromium's headless shell (downloaded on first use, ~100 MB) and
// draws WebGL in software on every core for a few seconds — enough to
// disturb the tests that measure time. So this one runs only when asked:
//
//   MICROFACTORY_SHOT_TEST=1 node --test test/shot.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const asked = process.env.MICROFACTORY_SHOT_TEST === '1';

test('the real page is opened with no screen: a step runs in it and the viewer\'s own pictures are saved', { skip: !asked && 'set MICROFACTORY_SHOT_TEST=1 to run it', timeout: 600_000 }, () => {
  const names = ['page', 'view', 'view-close'].map(n => `${ROOT}.runs/demo-application-${n}.png`);
  for (const f of names) rmSync(f, { force: true });
  const r = spawnSync('node', ['scripts/shot.mjs', 'demo-application', 'holder', '--run', 'pick-place-case', '--size', '1000x700'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^DONE in the page: pick-place-case/m);
  assert.match(r.stdout, /front_case_6: moved [\d.]+ mm, now at x 525\.\d y 87\.\d/, 'the page puts the case where the headless run does');
  for (const f of names) {
    assert.ok(existsSync(f), `${f} was not saved`);
    const png = readFileSync(f);
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${f} is not a PNG`);
    assert.ok(png.length > 20_000, `${f} is ${png.length} bytes: an empty picture`);
  }
  // the page is the size that was asked for
  assert.equal(readFileSync(names[0]).readUInt32BE(16), 1000);
  // something that is not there is said, with the exit code for "could not be done"
  const none = spawnSync('node', ['scripts/shot.mjs', 'no-such-application'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /no application 'no-such-application'/);
});
