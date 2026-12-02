#!/usr/bin/env node
// One command for the whole cycle of the page beside a chat (AGENTS.md,
// "Run"): run the loops with no viewer, and — when they end as they
// should — compile the page and say exactly what to publish.
//
//   node scripts/live.mjs [<application> …]     these applications' loops (default: every application's)
//   node scripts/live.mjs --published           no run, no build: the publish went through — note it,
//                                               so that the next one sends only what changed
//
//   --shot      also draw the scene each loop leaves (the whole cell, and a close-up of the tool and
//               the parts that moved); their paths are printed. Without it a failed loop is still drawn
//   --no-run    compile without running anything (nothing an application runs was changed: a note, a name)
//
// What it prints, per application: first, anything wrong with the LAYOUT
// as the files describe it (two things in the same space, something not on
// the table or under it) — then DONE with every part that moved and
// where it is now — or FAILED, with the error as the page would show it,
// the last lines of the log and the pictures of the scene as it was left.
// When a loop failed NOTHING IS COMPILED: the page keeps showing the last
// state that ran. Then the publish call, as JSON: the arguments of the
// Artifact tool, complete. Exit 0 compiled, 1 a loop failed, 2 it could
// not be done.
//
// This is the quick check for a change to an APPLICATION (its layout,
// items, steps, loop). A change to viewer/, scripts/ or the robot needs
// the whole one as well: ./scripts/check.sh.
import { readFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const published = flag('--published'), shot = flag('--shot'), noRun = flag('--no-run');
const cannot = msg => { console.error(`live: ${msg}`); process.exit(2); };
if (args.some(a => a.startsWith('--'))) cannot('usage: node scripts/live.mjs [<application> …] [--shot] [--no-run]   |   node scripts/live.mjs --published');
const build = (...more) => {
  try { return execFileSync('node', ['scripts/build-artifact.mjs', '--live', ...more], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (e) { cannot(`the page could not be compiled:\n${(e.stderr || e.stdout || e.message).trim()}`); }
};

if (published) { process.stdout.write(build('--published')); process.exit(0); }

const all = readdirSync(`${ROOT}applications`).filter(a => existsSync(`${ROOT}applications/${a}/application.json`)).sort();
for (const a of args) if (!all.includes(a)) cannot(`no application '${a}' — there ${all.length === 1 ? 'is' : 'are'}: ${all.join(', ') || 'none'}`);
const apps = args.length ? args : all;
const mm = v => (v * 1000).toFixed(1);

// ---- run ----
let failed = 0;
if (!noRun) {
  const { openCell, drawCell } = await import('./headless-cell.mjs');
  for (const app of apps) {
    let cell;
    try { cell = await openCell(app); }
    catch (e) { failed++; console.log(`${app}: FAILED — the application does not load: ${e.message}\n`); continue; }
    // a bad placement, said before it shows up as something else (not a refusal: it may be meant)
    const odd = await cell.layoutProblems();
    for (const line of odd) console.log(`${app}: LAYOUT — ${line}`);
    if (!cell.loop.length) { console.log(`${app}: no step is in its loop — nothing to run\n`); continue; }
    const res = await cell.run(cell.loop);
    if (res.ok) console.log(`${app}: loop DONE — ${res.ran.join(', ')} (${res.seconds} s); holding: ${res.held ?? 'nothing'}`);
    else {
      failed++;
      console.log(`${app}: loop FAILED at ${res.step ?? '?'}: ${res.error}`);
      for (const l of (res.log ?? []).slice(-12)) console.log('    ' + l);
    }
    for (const p of res.parts_moved ?? []) console.log(`  ${p.id}: moved ${p.moved_mm} mm, now at x ${mm(p.to_m[0])} y ${mm(p.to_m[1])} z ${mm(p.to_m[2])}`);
    if (shot || !res.ok) {
      mkdirSync(`${ROOT}.runs`, { recursive: true });
      const whole = `${ROOT}.runs/${app}-headless.png`, close = `${ROOT}.runs/${app}-headless-close.png`;
      drawCell(cell, whole);
      const near = drawCell(cell, close, { near: [...(res.parts_moved ?? []).map(p => p.id), ...(res.held ? [res.held] : [])] });
      console.log(`  pictures (open them): ${whole}${near ? `\n                        ${close}  (close-up: the tool and the parts that moved)` : ''}`);
    }
    console.log('');
  }
}
if (failed) {
  console.log(`NOT COMPILED: ${failed} loop${failed > 1 ? 's' : ''} failed, and the page keeps the last state that ran. Fix, then run this again.`);
  process.exit(1);
}

// ---- compile ----
const said = build().trim().split('\n');
console.log(said.filter(l => /^(built|since the last publish|the folder as it is)/.test(l)).join('\n'));
const p = JSON.parse(readFileSync(`${ROOT}dist/live/publish.json`, 'utf8'));
let url = null;
try { url = JSON.parse(readFileSync(`${ROOT}artifact.local.json`, 'utf8')).live?.url ?? null; } catch { /* nothing published from here yet */ }

// ---- what to publish ----
const call = url && p.files_changed
  ? { url, file_path: p.file_path, root: p.root, files: p.files_changed, capabilities: p.capabilities }
  : { ...(url ? { url } : { icon: p.icon }), file_path: p.file_path, root: p.root, files: p.files, capabilities: p.capabilities, title: p.title, description: p.description };
if (!Object.keys(call.files).length) delete call.files;
console.log(`\nPUBLISH — the Artifact tool, with exactly these arguments (${url ? 'a new version of the page beside the chat' : 'the FIRST publish: a new private artifact'}):`);
console.log(JSON.stringify(call));
console.log(url
  ? '\nwhen it went through:  node scripts/live.mjs --published'
  : '\nwhen it went through:  write the address it returns to artifact.local.json as {"live": {"url": "<the address>"}}, then  node scripts/live.mjs --published');
