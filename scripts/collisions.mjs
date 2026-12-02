#!/usr/bin/env node
// EVERY collision of a run, with nothing ignored.
//
//   node scripts/collisions.mjs <application> [<step> …]        (default: the loop)
//   node scripts/collisions.mjs <application> --repeat 20        the steps again and again, each time from where the
//                                                               last left the cell (every place of a tray)
//   node scripts/collisions.mjs <application> --json
//
// The steps are run with no viewer at the pace the viewer runs them, and at
// every tick (a twentieth of a second) everything is asked for: what the
// arm, its tool and the part it holds touch — fixtures, parts, the table,
// the guard's ceiling, and THE ARM ITSELF — whether or not the step told
// the planner to ignore it (`ignore` is how a step says a contact is meant;
// here nothing is taken on trust). What comes out is one line per pair:
// how deep the worst of it was, in which step and command, and how long it
// lasted — and after it the CLOSEST APPROACHES: every pair that came within
// 20 mm without touching, with the gap.
//
// (A tool's hose is not part of this: it is not simulated — how it runs is settled on the real robot.)
//
// What is measured — all of it by MuJoCo: the arm's links, the flange stack
// and the tool are their real shapes (each mesh piece as a convex mesh); a
// fixture or part that brings its own convex pieces (item.json,
// `collision_pieces`) is those pieces exactly, so a needle beside a pin is
// measured to the hundredth of a millimetre; any other fixture or part is
// its box decomposition, good to a few millimetres.
//
// How to read it:
//  - "the arm's own …" is never meant: the arm ran into itself or its tool.
//    The planner refuses such a move since it checks this — a line here
//    means a move was planned with `ignore: ['arm']`.
//  - the tool against a part it takes hold of IN THAT STEP is marked as such
//    and not counted; a tool against the part it works on, or a held part against the seat it
//    is set into, by a millimetre or two: the contact the step is there for.
//    The model is boxes and capsules, good to a few millimetres — a fit
//    finer than that is checked by the application's own check (see
//    guides/steps.md), not here.
//  - anything else, or deeper: a collision.
// Exit 0 when nothing is deeper than 5 mm and the arm never meets itself.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2), json = args.includes('--json');
const ri = args.indexOf('--repeat'), repeat = ri >= 0 ? Math.max(1, Number(args.splice(ri, 2)[1]) || 1) : 1;
const [app, ...steps] = args.filter(a => !a.startsWith('--'));
if (!app || !existsSync(`${ROOT}applications/${app}/application.json`)) { console.error('usage: node scripts/collisions.mjs <application> [<step> …] [--json]'); process.exit(2); }
const { openCell } = await import('./headless-cell.mjs');
const cell = await openCell(app);
const { host } = cell;

const NEAR = 0.02;
const pairs = new Map(), close = new Map();
let ticks = 0, step = '';
const handled = new Set();                            // "<step>|<part>": the parts each step takes hold of
const say = host.api.log;
const update = host.update;
host.update = dt => {
  update(dt);
  if (!host.state.busy) return;                       // only while something moves
  ticks++;
  if (host.state.held) handled.add(`${step}|${host.state.held}`);
  handled.add(`${step}|${host.toolId()}`);            // a tool the step has on the arm: it is put into, or taken from, its stand
  for (const h of host.collisionsNow(NEAR)) {
    if (h.dist >= 0) {                                // not touching: how near it came
      const key = `${step}|${h.link} / ${h.item}`, c = close.get(key);
      if (!c || h.dist < c.gap) close.set(key, { link: h.link, item: h.item, gap: h.dist, step });
      continue;
    }
    const key = `${step}|${h.link} / ${h.item}`;
    const p = pairs.get(key) ?? { link: h.link, item: h.item, deepest_mm: 0, ticks: 0, step, command: '', self: /^the arm's own/.test(h.item) };
    p.ticks++;
    if (-h.dist * 1000 > p.deepest_mm) { p.deepest_mm = +(-h.dist * 1000).toFixed(2); p.step = step; p.command = (host.state.current ?? '').split(' ')[0]; p.at_mm = h.point.map(v => Math.round(v * 1000)); }
    pairs.set(key, p);
  }
};
host.setSpeed(1);
const ids = steps.length ? steps : cell.loop;
let res = { ok: true };
let rounds = 0;
for (; rounds < repeat && res.ok; rounds++)
  for (const id of ids) { step = repeat > 1 ? `${id} (round ${rounds + 1})` : id; res = await cell.run([id]); if (!res.ok) break; }
host.update = update;

const list = [...pairs.values()].sort((a, b) => b.deepest_mm - a.deepest_mm);
// the tool on the part it takes hold of is the contact the step is there for (the tool's capsules are fat:
// fingers closed on a part read as centimetres "deep")
for (const p of list) p.meant = p.link === 'tool' && handled.has(`${p.step}|${p.item}`);
// (the changer going into a tool it takes, or leaving one it put down, is that contact too: the tool was on the arm in the step)
const bad = list.filter(p => p.self || (p.deepest_mm > 5 && !p.meant));
if (json) console.log(JSON.stringify({ ok: res.ok && !bad.length, ran: ids, error: res.error, ticks, pairs: list, closest: [...close.entries()].filter(([k]) => !pairs.has(k)).map(([, c]) => ({ ...c, gap_mm: +(c.gap * 1000).toFixed(1) })) }, null, 1));
else {
  console.log(res.ok ? `ran ${ids.join(', ')}${repeat > 1 ? `, ${rounds} times` : ''} — ${ticks} ticks checked` : `FAILED at ${res.step}: ${res.error}`);
  if (!list.length) console.log('nothing touched anything');
  else {
    console.log('\nwhat touched what (deepest first):');
    for (const p of list) console.log(`  ${String(p.deepest_mm).padStart(6)} mm  ${p.link} / ${p.item}   in ${p.step}${p.command ? `, ${p.command}` : ''}, near (${p.at_mm?.join(', ')}) mm${p.self ? '   <-- THE ARM ITSELF' : p.meant ? '   (the tool on what it handles)' : p.deepest_mm > 5 ? '   <-- deep' : ''}`);
  }
  const nearest = [...close.entries()].filter(([k]) => !pairs.has(k)).map(([, c]) => c).sort((a, b) => a.gap - b.gap);
  if (nearest.length) {
    console.log(`\nclosest approaches without touching (under ${NEAR * 1000} mm):`);
    for (const c of nearest.slice(0, 12)) console.log(`  ${(c.gap * 1000).toFixed(c.gap < 0.001 ? 2 : 1).padStart(6)} mm  ${c.link} / ${c.item}   in ${c.step}`);
    if (nearest.length > 12) console.log(`  … and ${nearest.length - 12} more`);
  }
  console.log(bad.length ? `\n${bad.length} to look at` : '\nno collision: nothing deeper than 5 mm, and the arm never meets itself');
}
process.exit(res.ok && !bad.length ? 0 : 1);
