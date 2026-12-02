#!/usr/bin/env node
// Look at the cell's scene with no viewer: MEASURE it and DRAW it — the
// scene the physics has, as the application's files describe it or as a
// run leaves it. For working where there is no window to look into (a
// sandbox, a server), and for checking a layout before a step is written.
//
//   node scripts/scene.mjs <application>                    every fixture and part: the centre of its top, mm
//   node scripts/scene.mjs <application> <id> [<id> …]      these in full: top centre, long edge, the box it fills
//
//   --run <step>[,<step>…]   first run these steps, back to back (as run-step.mjs --headless does)
//   --loop                   first run the application's loop
//   --shot                   also draw the scene to a PNG (its path is printed; open it): four views
//                            at one scale — isometric, top, front, right. With ids, a second sheet
//                            is a close-up of the tool and those items
//   --boxes                  (--shot) fixtures and parts as the BOXES the physics collides with
//                            instead of their visual meshes — what MuJoCo sees. When a part rests
//                            where it should not, or a move reports a contact that is not in the
//                            picture, this is the picture to look at
//   --contacts               list what touches what now: the two ids, how many points, how deep
//
// It starts by saying what is wrong with the LAYOUT, if anything: two things
// placed in the same space (deeper than 3 mm — parts rest a little into what
// carries them), a fixture that is not on the table, something under the
// table top or taller than the guard.
//
// The measurements are the ones a step gets (topCenter, topLongAxis): from
// the collision geometry at the item's present pose, never CAD origins.
// Exit code 0; 1 when a run that was asked for failed (the scene is still
// measured and drawn, as the failure left it); 2 when it could not be made.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { openCell, drawCell } from './headless-cell.mjs';
import { measureText } from '../viewer/share.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const value = name => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; args.splice(i, 2); return v ?? ''; };
const loop = flag('--loop'), shot = flag('--shot'), boxes = flag('--boxes'), contacts = flag('--contacts');
const run = value('--run');
const [app, ...ids] = args;
const cannot = msg => { console.error(`scene: ${msg}`); process.exit(2); };
if (!app || args.some(a => a.startsWith('--')) || run === '' || (boxes && !shot))
  cannot('usage: node scripts/scene.mjs <application> [<id> …] [--run <step>[,<step>…] | --loop] [--shot [--boxes]] [--contacts]');

let cell;
try { cell = await openCell(app); } catch (e) { cannot(`the application could not be loaded: ${e.message}`); }

// the layout as the files describe it, before anything runs
const odd = await cell.layoutProblems();
if (odd.length) console.log(`LAYOUT — ${odd.length === 1 ? 'something is' : `${odd.length} things are`} wrong with what stands where:\n${odd.map(l => '  ' + l).join('\n')}\n`);

let failed = false;
if (run || loop) {
  const res = await cell.run(loop ? cell.loop : run.split(',').filter(Boolean));
  if (!res.ran) cannot(res.error);
  failed = !res.ok;
  console.log(res.ok ? `after ${res.ran.join(', ')} (done):\n` : `after ${res.ran.join(', ')} — FAILED at ${res.step}: ${res.error}\nthe scene as the failure left it:\n`);
}

console.log(measureText(cell.host, ids, { tool: cell.tool, probe: id => cell.mjWorld.probePoints?.(id) ?? null }));

if (contacts) {
  // within half a millimetre counts as touching; parts against parts too
  const pairs = new Map();
  try {
    for (const c of cell.mjWorld.contacts(0.0005, (cell.cell.parts ?? []).map(p => p.id), { partPairs: true })) {
      const key = [c.a ?? '?', c.b ?? '?'].sort().join(' — ');
      const p = pairs.get(key) ?? { n: 0, deepest: Infinity };
      p.n++; p.deepest = Math.min(p.deepest, c.dist);
      pairs.set(key, p);
    }
    console.log(`\ncontacts now (within 0.5 mm)${pairs.size ? ':' : ': none'}`);
    for (const [key, p] of [...pairs].sort()) console.log(`  ${key}: ${p.n} point${p.n > 1 ? 's' : ''}, ${p.deepest < 0 ? `deepest ${(-p.deepest * 1000).toFixed(2)} mm INTO each other` : `nearest gap ${(p.deepest * 1000).toFixed(2)} mm`}`);
  } catch (e) { console.log(`\ncontacts could not be read: ${e.message}`); }
}

if (shot) {
  const dir = `${ROOT}.runs`;
  mkdirSync(dir, { recursive: true });
  const name = `${app}-scene${boxes ? '-boxes' : ''}`;
  const note = drawCell(cell, `${dir}/${name}.png`, { boxes });
  console.log(`\npicture (open it): ${note}`);
  if (ids.length) {
    const close = drawCell(cell, `${dir}/${name}-close.png`, { boxes, near: ids });
    if (close) console.log(`close-up of the tool and ${ids.join(', ')}: ${close}`);
  }
}
process.exit(failed ? 1 : 0);
