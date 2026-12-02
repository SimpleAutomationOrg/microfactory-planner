#!/usr/bin/env node
// SEE the page as the user sees it, with no screen: the compiled page (the
// one that stands beside a chat) is opened in a headless browser here, and
// pictures of it are saved. These are the viewer's own renders — the real
// 3D scene with everything the viewer draws (the breadboard and its holes,
// the guard, shadows, the dock) — not the drawn sheets of `--headless --shot`.
//
//   node scripts/shot.mjs <application>                        the page, and the scene
//   node scripts/shot.mjs <application> <id> [<id> …]          … with a close-up that takes these items in
//   node scripts/shot.mjs <application> --run <step>[,<step>…] run these steps in the page first
//   node scripts/shot.mjs <application> --loop                 run the loop in the page first
//   … --run <step> --prepared                                  that step from a prepared scene: the loop's earlier
//                                                              steps are done first (as the viewer's ▶ on a row does)
//
//   --size WxH   the page's size in pixels (default 1400x900)
//   --style name the view's style: classic, calm, calm-dusk, minimal, bright, bright-tools, clean, clean-light (viewer/style.js)
//   --only       the close-up takes in the named items alone (not the tool, not what a run moved)
//   --from x,y,z where the close-up looks from, a direction in the table frame (default 0.35,-1,0.7)
//
// What is saved (the paths are printed; open them):
//   .runs/<application>-page.png         the whole page as it stands: the view from where it opens, the dock
//   .runs/<application>-view.png         the whole cell, from the front and above (a camera of its own)
//   .runs/<application>-view-close.png   a close-up: the tool, the parts a run moved, the items named
//
// With a run, what came of it is printed as scripts/run-step.mjs prints it:
// done or the error, every part that moved. Exit 0; 1 when the page did not
// load the cell or the run failed (the pictures are still taken); 2 when no
// browser could be had here.
//
// THE BROWSER, driven through playwright-core (a dev dependency), is the
// first of these that starts:
//   1. the Chrome the machine already has — $CHROME_PATH (a Claude cloud
//      session sets it: Chrome for Testing is installed there), or Chrome
//      in its usual place;
//   2. Chromium's headless shell from playwright's own cache;
//   3. that shell, downloaded now (about 100 MB, once) — which a cloud
//      session's network does not allow, and does not need: it has 1.
// Where none can be had this says so and stops: use the drawn pictures
// instead (`node scripts/run-step.mjs <application> <step> --headless --shot`).
//
// THE NETWORK is not needed. The page asks a CDN for three.js, MuJoCo's
// module and the stripper of TypeScript types (a cloud session cannot
// reach that CDN): the first two are handed over from node_modules, and
// for the third the steps are stripped here, by node, when the CDN does
// not answer (`--no-cdn` never asks it).
import { openRealPage } from './real-page.mjs';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync, statSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const value = name => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? ''; };
const loop = flag('--loop'), prepared = flag('--prepared'), run = value('--run'), size = value('--size') ?? '1400x900', noCdn = flag('--no-cdn'), only = flag('--only'), from = value('--from'), style = value('--style');
const [app, ...ids] = args;
const cannot = (msg, code = 2) => { console.error(`shot: ${msg}`); process.exit(code); };
const [W, H] = size.split('x').map(Number);
if (!app || args.some(a => a.startsWith('--')) || run === '' || !(W > 200 && H > 200))
  cannot('usage: node scripts/shot.mjs <application> [<id> …] [--run <step>[,<step>…] [--prepared] | --loop] [--size WxH] [--no-cdn]');
if (!existsSync(`${ROOT}applications/${app}/application.json`)) cannot(`no application '${app}'`);
const DRAWN = 'the drawn pictures still work: node scripts/run-step.mjs <application> <step> --headless --shot, or node scripts/scene.mjs <application> --shot';

// ---- the page, compiled from the folder as it is and opened with no screen (scripts/real-page.mjs) ----
const opened_ = await openRealPage({ app, width: W, height: H, noCdn, who: 'shot', DRAWN });
const { page, errors, stop } = opened_;
let failed = opened_.failed;

// ---- run, and take the scene's pictures ----
mkdirSync(`${ROOT}.runs`, { recursive: true });
const save = (name, dataUrl) => {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) return null;
  const path = `${ROOT}.runs/${app}-${name}.png`;
  writeFileSync(path, Buffer.from(dataUrl.slice(22), 'base64'));
  return path;
};
const mm = v => (v * 1000).toFixed(1);
let pictures = {};
if (!failed) {
  if (run || loop) {
    const res = await page.evaluate(async job => {
      const r = await fetch('/__run/request', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Microfactory': 'chat' }, body: JSON.stringify(job) });
      return r.json();
    }, { app, steps: loop ? [] : run.split(',').filter(Boolean), loop, reset: true, shot: true, fast: true, prepared, timeout: 300 });
    if (!res.ran) { console.log(`the run could not be made: ${res.error ?? 'no result'}`); failed = true; }
    else {
      console.log(res.ok ? `DONE in the page: ${res.ran.join(', ')}${res.seconds !== undefined ? ` (${res.seconds} s)` : ''}` : `FAILED in the page at ${res.step ?? '?'}: ${res.error}`);
      if (!res.ok) { failed = true; for (const l of (res.log ?? []).slice(-10)) console.log('    ' + l); }
      for (const p of res.parts_moved ?? []) console.log(`  ${p.id}: moved ${p.moved_mm} mm, now at x ${mm(p.to_m[0])} y ${mm(p.to_m[1])} z ${mm(p.to_m[2])}`);
      if (res.real?.length) { console.log('methods named for the real robot (the notices on the page):'); for (const n of res.real) console.log(`  using ${n.use}${n.why ? ` — ${n.why}` : ''}`); }
    }
  }
  if (style) await page.evaluate(n => window.setStyle(n), style).catch(e => console.log(`the style could not be set: ${e.message}`));
  // (taken after the run, so that the close-up can take the named items in as well)
  pictures = await page.evaluate(([names, opts]) => { const r = window.sceneShots(names, opts); return { shot: r.shot, shot_close: r.shot_close }; }, [ids, { only, ...(from ? { from: from.split(',').map(Number) } : {}) }]).catch(e => { console.log(`the scene's own pictures could not be taken: ${e.message}`); return {}; });
}
const whole = save('view', pictures.shot), close = save('view-close', pictures.shot_close);
const pagePath = `${ROOT}.runs/${app}-page.png`;
// the page draws again, and two frames later it is as a person would see it
await page.evaluate(() => { window.MICROFACTORY_NO_DRAW = false; return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))); }).catch(() => {});
await page.screenshot({ path: pagePath });

console.log(`\npictures of the real page (open them):`);
console.log(`  the page as it stands:  ${pagePath}`);
if (whole) console.log(`  the whole cell:         ${whole}`);
if (close) console.log(`  close-up${ids.length ? ` (the tool, ${ids.join(', ')}${run || loop ? ', what moved' : ''})` : ' (the tool' + (run || loop ? ' and what moved)' : ')')}:  ${close}`);
if (errors.length && !failed) console.log(`\nthe page reported ${errors.length} error${errors.length > 1 ? 's' : ''} in its console:\n${errors.slice(-5).map(l => '  ' + l).join('\n')}`);
await stop(failed ? 1 : 0);
