#!/usr/bin/env node
// Run steps in the simulation and report what came of it.
//
//   node scripts/run-step.mjs <application> <step> [<step> …]    these steps, back to back
//   node scripts/run-step.mjs <application> --loop               the application's loop
//   node scripts/run-step.mjs <application> --last-failure       the last run that FAILED in the viewer,
//                                                                as it was recorded (no run is made)
//
//   --headless    run here, with no window: nobody watches, nothing has to be open, and it is fast.
//                 Same planner, physics and steps as the viewer. Always starts from the application
//                 as its files describe it. Where there is no viewer (a sandbox, a server) this is
//                 the way to run.
//   --prepared    run the step from a PREPARED scene: the loop's steps that come before it are done
//                 first (unseen in the viewer, at once), then the step itself. For a step from the
//                 middle of the loop, which expects what the earlier ones leave — the viewer's ▶ on
//                 a row does the same. Nothing is prepared for the loop's first step or for a step
//                 that is not in the loop.
//   --keep        (viewer) do not reset the scene first: carry on from how the last run left it
//   --shot        also save pictures of the scene after the run: the whole cell, and a close-up of
//                 the tool and the parts that moved (their paths are printed; open them). In the
//                 viewer they are its own 3D pictures; with --headless they are drawn sheets of
//                 four views at one scale (isometric, top, front, right)
//   --boxes       (--headless --shot) draw fixtures and parts as the boxes the physics collides
//                 with, not their visual meshes: what MuJoCo sees
//   --slow        (viewer) at the speed the viewer is set to (default: as fast as it plays)
//   --timeout N   (viewer) give up waiting after N seconds (default 300)
//   --json        print the raw result
//
// Without --headless the run happens in the REAL viewer the user has open
// on that application — they see the arm move, and pictures can be taken.
// The viewer must be open and on screen. What comes back either way: done,
// or the error exactly as the viewer shows it; the log lines; every part
// that is no longer where the layout put it; what is held; the IO; the
// arm's joints. Exit code 0 when the run finished, 1 when it failed, 2
// when it could not be made.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const value = (name, d) => { const i = args.indexOf(name); if (i < 0) return d; const v = args[i + 1]; args.splice(i, 2); return v; };
const loop = flag('--loop'), keep = flag('--keep'), shot = flag('--shot'), slow = flag('--slow'), json = flag('--json');
const headless = flag('--headless'), last = flag('--last-failure'), boxes = flag('--boxes'), prepared = flag('--prepared');
const timeout = Number(value('--timeout', 300));
const [app, ...steps] = args;
const cannot = msg => { console.error(`run-step: ${msg}`); process.exit(2); };
if (!app || (!loop && !last && !steps.length) || args.some(a => a.startsWith('--')))
  cannot('usage: node scripts/run-step.mjs <application> <step> [<step> …] | --loop | --last-failure   [--headless] [--prepared] [--keep] [--shot] [--boxes] [--slow] [--timeout N] [--json]');
if (boxes && !(headless && shot)) cannot('--boxes goes with --headless --shot');
if (prepared && (loop || last)) cannot('--prepared is for steps run alone: the loop prepares itself');
if (prepared && keep) cannot('--prepared resets the scene and does the earlier steps of the loop: leave --keep out');
if (!existsSync(`${ROOT}applications/${app}/application.json`)) cannot(`no application '${app}'`);

const mm = v => (v * 1000).toFixed(1);
function print(res) {
  if (res.when) console.log(`recorded ${res.when} — the last run that failed in the viewer\n`);
  if (res.stale) console.log('NOTE: files changed since the viewer loaded this application (layout, items, grippers), and it has not reloaded yet:\n      this run used the OLD ones. Step files are always read fresh.\n');
  const before = res.prepared?.length ? ` — from a prepared scene (done first: ${res.prepared.join(', ')})` : '';
  console.log(res.ok ? `DONE: ${res.ran.join(', ')}${res.seconds !== undefined ? ` (${res.seconds} s)` : ''}${res.headless ? ' — without the viewer' : ''}${before}`
    : `FAILED at ${res.step ?? '?'}: ${res.error}${res.ran ? `   (running: ${res.ran.join(', ')})` : ''}`);
  if (prepared && !res.prepared?.length && res.ran) console.log(`(nothing was prepared: ${res.ran[0]} is ${res.not_in_loop ? 'not in the loop' : 'the first step of the loop'})`);
  if (res.log?.length) { console.log('\nlog:'); for (const l of res.log) console.log('  ' + l); }
  if (res.joins?.length) {
    console.log('\nNOT CONNECTED — a step works with another tool than the one the step before left on the arm (put on by magic; add a tool-change step):');
    for (const j of res.joins) console.log(`  ${j.step}: ${j.tool}`);
  }
  if (res.real?.length) {
    console.log('\nmethods named for the real robot (shown in the viewer as the step runs):');
    for (const n of res.real) console.log(`  using ${n.use}${n.why ? ` — ${n.why}` : ''}   [${n.at}]`);
  }
  if (Object.keys(res.fills ?? {}).length) console.log(`\nfilled: ${Object.entries(res.fills).map(([id, f]) => `${id} ${Math.round(f * 100)} %`).join(', ')}`);
  console.log(`\ntool on the arm: ${res.tool}; holding: ${res.held ?? 'nothing'}; io: ${JSON.stringify(res.io ?? {})}`);
  console.log(`joints (deg): ${JSON.stringify(res.joints_deg)}`);
  if (res.parts_moved?.length) {
    console.log('\nparts no longer where the layout put them (table frame, mm):');
    for (const p of res.parts_moved) console.log(`  ${p.id}: moved ${p.moved_mm} mm, now at x ${mm(p.to_m[0])} y ${mm(p.to_m[1])} z ${mm(p.to_m[2])} (was x ${mm(p.from_m[0])} y ${mm(p.from_m[1])} z ${mm(p.from_m[2])})`);
  } else console.log('\nno part moved');
  if (res.picture) console.log(`\npictures (open them): the whole cell: ${res.picture}` + (res.picture_close ? `\n                      close-up of the tool and the parts that moved: ${res.picture_close}` : ''));
  if (res.picture_note) console.log(`on each sheet: ${res.picture_note.replace(/^.*?\.png: /, '')}` + (res.picture_close_note ? `\nthe close-up's scale: ${/One scale: [^.]*\.\d+ px per mm[^.]*\.[^.]*\./.exec(res.picture_close_note)?.[0] ?? ''}` : ''));
}
const finish = res => {
  if (json) console.log(JSON.stringify(res, null, 1)); else print(res);
  process.exit(res.ok ? 0 : 1);
};

// ---- the record of the last failed run ----
if (last) {
  const path = `${ROOT}applications/${app}/runs/last-failure.json`;
  if (!existsSync(path)) { console.log(`no failed run is recorded for '${app}' (a record is kept when a run fails in the viewer)`); process.exit(0); }
  const rec = JSON.parse(readFileSync(path, 'utf8'));
  if (json) console.log(JSON.stringify(rec, null, 1)); else print(rec);
  process.exit(0);
}

// ---- here, with no window ----
if (headless) {
  if (keep) cannot('--keep needs the viewer: leave --headless out');
  const { openCell, drawCell } = await import('./headless-cell.mjs');
  let cell;
  try { cell = await openCell(app); } catch (e) { cannot(`the application could not be loaded: ${e.message}`); }
  const { stepsBefore } = await import('../viewer/step-order.js');
  const res = await cell.run(loop ? cell.loop : steps, { prepare: prepared ? stepsBefore(cell.loop, steps[0]) : [] });
  if (prepared && !cell.loop.includes(steps[0])) res.not_in_loop = true;
  if (!res.ran) cannot(res.error);
  if (shot) {
    const dir = `${ROOT}.runs`;
    mkdirSync(dir, { recursive: true });
    const name = `${app}-headless${boxes ? '-boxes' : ''}`;
    res.picture = `${dir}/${name}.png`;
    res.picture_note = drawCell(cell, res.picture, { boxes });
    const near = [...(res.parts_moved ?? []).map(p => p.id), ...(res.held ? [res.held] : [])];
    const close = `${dir}/${name}-close.png`;
    const note = drawCell(cell, close, { boxes, near });
    if (note) { res.picture_close = close; res.picture_close_note = note; }
  }
  finish(res);
}

// ---- in the viewer the user has open ----
let port;
try { port = JSON.parse(readFileSync(ROOT + '.server.json', 'utf8')).port; }
catch { cannot('the viewer\'s server is not running here (no .server.json): start it with `python3 viewer/serve.py`, or open the Microfactory app — or add --headless to run without the viewer'); }

let res;
try {
  const r = await fetch(`http://127.0.0.1:${port}/__run/request`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Microfactory': 'chat' },
    body: JSON.stringify({ app, steps, loop, reset: !keep, shot, fast: !slow, prepared, timeout }),
    signal: AbortSignal.timeout((timeout + 30) * 1000),
  });
  res = await r.json();
} catch (e) { cannot(`the viewer's server did not answer on port ${port}: ${e.message} — add --headless to run without the viewer`); }
if (!res.ran) cannot((res.error ?? 'no result') + (/not open/.test(res.error ?? '') ? ' — or add --headless to run without the viewer' : ''));
if (prepared && !res.prepared?.length) {
  const inLoop = JSON.parse(readFileSync(`${ROOT}applications/${app}/application.json`, 'utf8')).loop?.steps ?? [];
  if (!inLoop.includes(steps[0])) res.not_in_loop = true;
}
finish(res);
