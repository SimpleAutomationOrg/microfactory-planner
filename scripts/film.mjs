#!/usr/bin/env node
// RECORD the page at work: a video of the real page (the one that stands
// beside a chat) being used — the view turned and zoomed with the mouse, a
// step started with its button, the loop run — made frame by frame with no
// screen and no screen recorder.
//
//   node scripts/film.mjs <application> <film> [--seconds N] [--software]
//
//   -> .runs/<application>-<film>.mp4
//
// A film is a small module, applications/<application>/films/<film>.mjs. Either a
// script that USES the page with the mouse (below), or — `direct(now)` in place of
// `script` — a film that FOLLOWS a run with no pointing and no clicking: the view
// is taken from place to place, the pace is set passage by passage, and the
// picture zooms out from the view to the whole page, dock and all, when that is wanted
// (see `follow` in this file for what `direct` is given and answers).
// The size of the page, and a script that USES it —
//
//   export default {
//     size: [1280, 720], scale: 1.5, fps: 30,       // the page's size; how much finer the picture is; frames a second
//     async script(s) {
//       await s.wait(1);
//       await s.drag([700, 300], [900, 260], 2);    // a real drag on the view: it orbits
//       await s.wheel(-400, 1.5);                    // the wheel: closer
//       await s.click('#btnLoop');                   // a real click on a real button
//       s.pace(4);                                   // from here four seconds of the run pass per second of film
//       await s.until(now => !now.running);          // … until the run is over
//     },
//   };
//
// What the script has (every one of them makes frames; positions are page pixels):
//   s.wait(seconds)                      the page as it is, for a while
//   s.move([x, y], seconds)              the pointer goes there
//   s.drag(from, to, seconds, button?)   press, move, let go ('left' orbits the view, 'right' pans it)
//   s.wheel(amount, seconds)             the wheel, where the pointer is (negative: closer)
//   s.click(selector | [x, y])           the pointer goes to it and clicks
//   s.choose(selector, value)            a value of a <select>
//   s.key(k)                             a key (the page's own: F goes to the selected part, or home)
//   s.where(text)                        where on the page the item whose name contains `text` is drawn now: [x, y]
//   s.until(now => …, { most })          frames until it is true; `now` is where the run is: running, busy, step,
//                                        said (the step's last cell.log line), command, fills
//   s.pace(k)                            how many seconds of the run pass per second of film, from here on (1: as it is)
//   s.box(selector)                      where an element is: { x, y, width, height }
// Every frame the run is advanced by exactly pace / fps seconds and the page is photographed: nothing
// depends on how fast this machine draws. NOTHING IS ADDED to the picture — no captions, no labels:
// what is on it is what the page itself shows (and the pointer). --seconds N stops after N seconds of film (to try a beginning).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openRealPage } from './real-page.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const value = name => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? ''; };
// --software draws without the graphics card (slow: about half a second a frame); the picture is the same.
const software = flag('--software'), most = Number(value('--seconds') ?? 0);
const [app, name] = args;
const cannot = msg => { console.error(`film: ${msg}`); process.exit(2); };
if (!app || !name || args.length !== 2) cannot('usage: node scripts/film.mjs <application> <film> [--seconds N] [--software]');
const filmPath = `${ROOT}applications/${app}/films/${name}.mjs`;
if (!existsSync(filmPath)) cannot(`no film '${name}' in ${app}: applications/${app}/films/${name}.mjs`);
if (spawnSync('ffmpeg', ['-version']).status !== 0) cannot('ffmpeg is not installed (it joins the frames into the video)');
const spec = (await import(pathToFileURL(filmPath))).default;
if (typeof spec?.script !== 'function' && typeof spec?.direct !== 'function') cannot(`${filmPath}: it must export default { size, fps, async script(s) } or { size, fps, direct(now) }`);

const [W, H] = spec.size ?? [1280, 720], fps = spec.fps ?? 30;
// A film that FOLLOWS a run zooms: its picture is a frame that moves over the page — out to the whole window,
// the page standing in it with a margin, in to the 3D view alone. The page itself is never scaled (scaling it
// a hair differently every frame makes the browser resample it, and the picture flickers): it is drawn fine
// enough for the closest frame, and the frame is cut out of each capture.
const following = typeof spec.direct === 'function';
// (`margin`: the page stood in from the window's edges on a plain ground — tried, and it did not look like the page;
// the picture zoomed out is the page itself, edge to edge, its own top line at the top)
const MARGIN = following && spec.margin ? spec.margin : null;
const [OUT_W, OUT_H] = spec.picture ?? [1920, 1080];
// (the dock is 285 px high: the view is the window's height less that and the margins; the picture's height
// over the view's is how fine the page must be drawn)
const SCALE = following ? OUT_H / (H - 285) : (spec.scale ?? 1.5);
const [FW, FH] = [W, H];
const { page, failed, errors, stop } = await openRealPage({ app, width: W + (MARGIN ? 2 * MARGIN[0] : 0), height: H + (MARGIN ? 2 * MARGIN[1] : 0), who: 'film', outDir: 'dist/film', gpu: !software, scale: SCALE, init: 'window.MICROFACTORY_KEEP_FRAME = true;' });
if (failed) await stop(1);

mkdirSync(`${ROOT}.runs`, { recursive: true });
const raw = `${ROOT}.runs/${app}-${name}.raw.mp4`, out = `${ROOT}.runs/${app}-${name}.mp4`;
const PW = following ? OUT_W : Math.round(FW * SCALE / 2) * 2, PH = following ? OUT_H : Math.round(FH * SCALE / 2) * 2;
// frames go to the encoder as PNG: lossless. (As JPEG they brought their own 8-pixel blocks into the dark, even
// parts of the picture, and the video's compression made those flicker.)
const enc = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
  '-vf', `scale=${PW}:${PH}:flags=lanczos`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', String(spec.crf ?? 15), '-preset', 'slow',
  // the page is dark and evenly lit: the encoder is told to spend its bits there (aq-mode 3), or the table turns into flickering blocks
  '-x264-params', 'aq-mode=3:aq-strength=1.3:psy-rd=0.6,0.0:deblock=0,0', '-movflags', '+faststart', raw], { stdio: ['pipe', 'inherit', 'inherit'] });
const encoded = new Promise(res => enc.on('close', res));
const where = await page.evaluate(([p, m]) => window.film.begin({ pointer: p, margin: m }), [!following, MARGIN]);
// the two ends of the zoom: the whole window, and the largest frame of the picture's shape inside the 3D view
const WHOLE = [0, 0, where.window[0], where.window[1]];
const inView = (() => { const [x, y, w, h] = where.view, a = OUT_W / OUT_H; const fw = Math.min(w, h * a), fh = fw / a; return [x + (w - fw) / 2, y + (h - fh) / 2, fw, fh]; })();

const ease = t => t * t * (3 - 2 * t);
const DONE = Symbol('enough');
let frames = 0, pace = 1, runTime = 0, now = { running: false }, mouse = [W * 0.55, H * 0.45];
let camNow = null, zoom = null;     // (direct) where the view is, and how far the picture has come in from the whole page to the 3D view alone (0 … 1)
async function frame() {
  now = await page.evaluate(([dt, view, cam]) => window.film.step(dt, view, cam), [pace / fps, 1 / fps, camNow]);
  // the picture's frame on the page: between the whole window (zoom 0) and the 3D view alone (zoom 1); eased in the frame's SIZE, as a lens zooms
  const clip = following ? (() => { const z = zoom ?? 1, k = Math.pow(inView[2] / WHOLE[2], z); const w = WHOLE[2] * k, h = WHOLE[3] * k, u = (WHOLE[2] - w) / (WHOLE[2] - inView[2] || 1);
    // (on whole pixels of the capture: a frame that lies between pixels is resampled, and differently every time)
    const px = v => Math.round(v * SCALE) / SCALE;
    return { x: px(WHOLE[0] + (inView[0] - WHOLE[0]) * u), y: px(WHOLE[1] + (inView[1] - WHOLE[1]) * u), width: px(w), height: px(h) }; })() : null;
  const jpg = await page.screenshot({ type: 'png', ...(clip ? { clip } : {}) });
  if (!enc.stdin.write(jpg)) await new Promise(res => enc.stdin.once('drain', res));
  frames++; runTime += pace / fps;
  if (frames % (fps * 5) === 0) console.error(`  ${(frames / fps).toFixed(0)} s of film — ${now.running ? `${now.step ?? ''} ${now.said ?? ''}` : 'idle'}`);
  if (most && frames >= most * fps) throw DONE;
}
const centre = async target => {
  if (Array.isArray(target)) return target;
  const b = await page.locator(target).first().boundingBox();
  if (!b) throw new Error(`film: nothing on the page matches ${target}`);
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const s = {
  get now() { return now; },
  pace(k) { pace = k; },
  box: sel => page.locator(sel).first().boundingBox(),
  async wait(seconds) { for (let i = 0, n = Math.max(1, Math.round(seconds * fps)); i < n; i++) await frame(); },
  async move(to, seconds = 0.7) {
    const from = [...mouse], n = Math.max(1, Math.round(seconds * fps));
    // not quite a straight line: a hand's path bows a little
    const bow = Math.min(40, Math.hypot(to[0] - from[0], to[1] - from[1]) * 0.08);
    for (let i = 1; i <= n; i++) {
      const k = ease(i / n), b = Math.sin(Math.PI * k) * bow;
      mouse = [from[0] + (to[0] - from[0]) * k + b * 0.4, from[1] + (to[1] - from[1]) * k - b];
      await page.mouse.move(mouse[0], mouse[1]);
      await frame();
    }
  },
  async drag(from, to, seconds = 2, button = 'left') {
    await s.move(from, 0.6);
    await page.mouse.down({ button });
    const n = Math.max(2, Math.round(seconds * fps));
    for (let i = 1; i <= n; i++) {
      const k = ease(i / n);
      mouse = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k];
      await page.mouse.move(mouse[0], mouse[1]);
      await frame();
    }
    await page.mouse.up({ button });
    await s.wait(0.4);                 // the view eases to rest
  },
  async wheel(amount, seconds = 1.5) {
    const n = Math.max(1, Math.round(seconds * fps));
    for (let i = 0; i < n; i++) { await page.mouse.wheel(0, amount / n); await frame(); }
    await s.wait(0.3);
  },
  async click(target) {
    await s.move(await centre(target), 0.8);
    await s.wait(0.15);
    await page.mouse.down(); await frame(); await frame();
    await page.mouse.up(); await frame();
  },
  async choose(sel, value) {
    await s.move(await centre(sel), 0.7);
    await s.wait(0.2);
    await page.selectOption(sel, value);
    await s.wait(0.5);
  },
  async key(k) { await page.keyboard.press(k); await s.wait(0.2); },
  // where a thing of the scene is on the page just now: the item whose name contains `text`
  where: text => page.evaluate(t => {
    let found = null;
    window.view.scene.traverse(o => { if (!found && typeof o.userData.itemName === 'string' && o.userData.itemName.includes(t) && o.visible) found = o; });
    if (!found) return null;
    const THREE = found.position.constructor, box = { min: null };
    const c = found.getWorldPosition(new THREE());
    c.project(window.view.camera);
    const r = window.view.renderer?.domElement?.getBoundingClientRect?.() ?? document.querySelector('#app canvas').getBoundingClientRect();
    return [r.left + (c.x + 1) / 2 * r.width, r.top + (1 - c.y) / 2 * r.height];
  }, text),
  async until(test, { most: limit = 60 } = {}) {
    for (let i = 0; i < limit * fps && !test(now); i++) await frame();
  },
};

const t0 = Date.now();
let error = null;
// ---- a film that FOLLOWS a run: nobody points or clicks; before every frame `direct(now)` says the pace, where
// the view is ({ eye, at, fov } in the table frame — it glides there in `glide` seconds, or jumps with `cut`),
// and `ui`: how far the picture has zoomed OUT from the 3D view to the whole page with its dock (0 the view alone
// … 1 the page as it is laid out) ----
async function follow() {
  const lerp = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  // a change of view is one steady move, only its first and last tenth softened
  const even = p => { const e = 0.1; p = Math.min(1, Math.max(0, p)); return p < e ? p * p / (2 * e * (1 - e)) : p > 1 - e ? 1 - (1 - p) * (1 - p) / (2 * e * (1 - e)) : (p - e / 2) / (1 - e); };

  // ---- 1. THE REHEARSAL: the run is gone through once, unseen, with the film's own pacing, and what `direct`
  // answers is written down frame by frame. A run is the same every time, so this is what the film will be — and
  // knowing it beforehand is what lets the view set off EARLY and be there when a thing begins, with the run never
  // held up for it. ----
  const wants = [];
  {
    let started = false, ran = false, after = 0, quietNow = { running: false };
    for (;;) {
      if (quietNow.running) ran = true;
      const want = spec.direct({ ...quietNow, film: wants.length / fps, frame: wants.length, t: runTime, started, done: ran && !quietNow.running }) ?? {};
      if (want.end) break;
      if (want.start && !started) { await page.evaluate(sel => document.querySelector(sel).click(), spec.start ?? '#btnLoop'); started = true; }
      wants.push({ ...want, clicked: started });
      const dt = (want.speed ?? 1) / fps;
      quietNow = await page.evaluate(([d, view]) => window.film.step(d, view, null, true), [dt, 1 / fps]);
      runTime += dt;
      if (ran && !quietNow.running && after++ >= (spec.outro ?? 0) * fps) break;
      if (wants.length > 60 * 60 * fps) throw new Error('the rehearsal did not end');
    }
    runTime = 0;
    // back to the beginning for the film itself: the page is opened afresh, so that it is as it opens — no step
    // ticked off, nothing said — and not as a run has left it
    await page.reload({ waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 180000 });
    await page.evaluate(([p, m]) => window.film.begin({ pointer: p, margin: m }), [!following, MARGIN]);
    if (typeof spec.rewind === 'function') spec.rewind();
  }
  const N = wants.length;

  // ---- 2. THE VIEW, frame by frame, from what was written down. Where the wanted view JUMPS (a new place to
  // look), the move to it is laid BEFORE the jump: it starts `glide` seconds early, from wherever the old view
  // is going meanwhile, and ends on the new one as the jump comes. The zoom likewise (`uiGlide`). ----
  const targets = [];
  { let last = null; for (const w of wants) { last = { eye: w.eye ?? last?.eye, at: w.at ?? last?.at, fov: w.fov ?? last?.fov ?? 45 }; targets.push(last); } }
  const first = targets.find(t => t.eye && t.at);
  for (const t of targets) { t.eye ??= first.eye; t.at ??= first.at; }
  const jumps = [];
  for (let i = 1; i < N; i++) {
    const a = targets[i - 1], b = targets[i], reach = Math.max(dist(b.eye, b.at), 1e-3);
    if (wants[i].cut || (dist(a.eye, b.eye) + dist(a.at, b.at)) / reach > 0.03 || Math.abs(a.fov - b.fov) > 1) jumps.push(i);
  }
  const cams = targets.map(t => ({ ...t }));
  // (`chase: true` in the film: the view does not set off early — it goes after each new view as it is asked for,
  // quickly at first and settling, most of the way in `glide` seconds; the zoom the same, in `uiGlide`)
  const chase = !!spec.chase;
  if (chase) {
    let c = cams[0];
    for (let i = 1; i < N; i++) {
      const k = wants[i].cut ? 1 : 1 - Math.exp(-(1 / fps) / ((wants[i].glide ?? 1.0) / 3)), to = targets[i];
      c = cams[i] = { eye: lerp(c.eye, to.eye, k), at: lerp(c.at, to.at, k), fov: c.fov + (to.fov - c.fov) * k };
    }
  }
  else jumps.forEach((j, n) => {
    if (wants[j].cut) return;
    const room = j - (n ? jumps[n - 1] : 0);                    // no further back than the jump before
    const len = Math.max(1, Math.min(Math.round((wants[j].glide ?? 2.0) * fps), room));
    const to = targets[j];
    for (let i = j - len; i < j; i++) {
      const p = even((i - (j - len) + 1) / len), from = cams[i];
      cams[i] = { eye: lerp(from.eye, to.eye, p), at: lerp(from.at, to.at, p), fov: from.fov + (to.fov - from.fov) * p };
    }
  });
  const zs = wants.map(w => 1 - Math.min(1, Math.max(0, w.ui ?? 0)));
  const zooms = [...zs], zoomTimes = [];
  if (chase) for (let i = 1; i < N; i++) zooms[i] = wants[i].cut ? zs[i] : zooms[i - 1] + (zs[i] - zooms[i - 1]) * (1 - Math.exp(-(1 / fps) / ((wants[i].uiGlide ?? 0.9) / 3)));
  else { let prev = 0;
    for (let i = 1; i < N; i++) if (zs[i] !== zs[i - 1]) {
      const len = Math.max(1, Math.min(Math.round((wants[i].uiGlide ?? 3.0) * Math.max(0.35, Math.abs(zs[i] - zs[i - 1])) * fps), i - prev));
      for (let k = i - len; k < i; k++) zooms[k] = zs[i - 1] + (zs[i] - zs[i - 1]) * even((k - (i - len) + 1) / len);
      zoomTimes.push(len / fps); prev = i;
    } }

  // ---- 3. THE FILM: the same run again, at the same pace, drawn from those views ----
  let started = false;
  for (let i = 0; i < N; i++) {
    if (wants[i].clicked && !started) { await page.evaluate(sel => document.querySelector(sel).click(), spec.start ?? '#btnLoop'); started = true; }
    pace = wants[i].speed ?? 1;
    camNow = cams[i]; zoom = zooms[i];
    await frame();
  }
  follow.zooms = zoomTimes;
}
try { if (typeof spec.script === 'function') await spec.script(s); else await follow(); } catch (e) { if (e !== DONE) error = e; }
enc.stdin.end();
await encoded;
await page.evaluate(() => window.film.end()).catch(() => {});

// nothing is added to the picture: what is on it is what the page shows
spawnSync('cp', [raw, out]);
spawnSync('rm', ['-f', raw]);

if (error) console.log(`the script stopped: ${error.message ?? error}`);
if (follow.zooms?.length) console.log(`zooms (seconds each): ${follow.zooms.map(v => v.toFixed(1)).join(', ')}`);
console.log(`film: ${(frames / fps).toFixed(1)} s, ${frames} frames at ${fps} fps, ${PW}x${PH} — ${runTime.toFixed(0)} s on the page's clock, made in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log(`  ${out}`);
if (errors.length) console.log(`the page reported ${errors.length} error(s) in its console:\n${errors.slice(-4).map(l => '  ' + l).join('\n')}`);
await stop(error ? 1 : 0);
