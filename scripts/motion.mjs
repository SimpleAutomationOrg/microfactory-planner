#!/usr/bin/env node
// How GOOD is a run's motion? What each step costs, and where the arm goes
// back and forth.
//
//   node scripts/motion.mjs <application> [<step> …]         (default: the loop)
//   node scripts/motion.mjs <application> --repeat 3         the steps again, from where the last round left the cell
//   node scripts/motion.mjs <application> --moves            every motion, not only the steps
//   node scripts/motion.mjs <application> --json
//
// The steps are run with no viewer. For each one: the time it takes at 1x
// playback, how far the tool's tip travels, how far the joints turn in all,
// and the fastest any joint goes. Then what a careful eye would look for:
//  - TRAVEL between places of work: how far the tip goes carrying nothing
//    and doing nothing — the share of the run that is only getting there;
//  - RETURNS: a move that ends where an earlier move of the same step began
//    (out and back), and a step that starts by undoing the last one's end;
//  - flips: the joints turn more than 120 degrees in all while the tip moves
//    under 30 mm — the wrist turning itself over.
// Whether a run is SAFE is another question, answered by scripts/collisions.mjs
// (everything that touched anything). Run both after changing a step or the
// layout; compare the numbers with the ones before.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2), json = args.includes('--json'), all = args.includes('--moves');
const ri = args.indexOf('--repeat'), repeat = ri >= 0 ? Math.max(1, Number(args.splice(ri, 2)[1]) || 1) : 1;
const [app, ...steps] = args.filter(a => !a.startsWith('--'));
if (!app || !existsSync(`${ROOT}applications/${app}/application.json`)) { console.error('usage: node scripts/motion.mjs <application> [<step> …] [--repeat N] [--moves] [--json]'); process.exit(2); }
const { openCell } = await import('./headless-cell.mjs');
const cell = await openCell(app);
const { host } = cell;
const ids = steps.length ? steps : cell.loop;

const rows = [];
let res = { ok: true };
for (let r = 0; r < repeat && res.ok; r++)
  for (const id of ids) {
    res = await cell.run([id], { carryOn: rows.length > 0 });
    rows.push({ step: repeat > 1 ? `${id} #${r + 1}` : id, moves: host.state.motions.map(m => ({ ...m })), joins: res.joins ?? [] });
    if (!res.ok) break;
  }

const sum = (ms, k) => ms.reduce((a, m) => a + m[k], 0);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const out = rows.map(r => {
  const ms = r.moves, moving = ms.filter(m => m.cmd !== 'waitMs');
  // out and back: a move that ends within 5 mm of where an earlier move of this step began, having gone 50 mm or more
  const returns = [];
  for (let i = 1; i < moving.length; i++)
    for (let j = 0; j < i; j++)
      if (moving[i].tip_m > 0.05 && moving[j].from && dist(moving[i].to, moving[j].from) < 0.005 && dist(moving[i].from, moving[j].from) > 0.05) { returns.push(`${moving[i].cmd} back to where ${moving[j].cmd} began`); break; }
  return { step: r.step, seconds: +sum(ms, 'seconds').toFixed(1), tip_m: +sum(ms, 'tip_m').toFixed(3), joints_deg: Math.round(sum(ms, 'joints_deg')),
    fastest_dps: Math.round(Math.max(0, ...ms.map(m => m.fastest_dps))),
    // a flip: the joints turn a lot while the tip hardly moves — the wrist turning itself over
    quick: ms.filter(m => m.joints_deg > 120 && m.tip_m < 0.03).length,
    transfers_m: +sum(ms.filter(m => m.cmd === 'transitTip' || m.cmd === 'moveJointsDeg'), 'tip_m').toFixed(3), returns, joins: r.joins, moves: ms };
});
const total = { seconds: +sum(out, 'seconds').toFixed(1), tip_m: +sum(out, 'tip_m').toFixed(3), joints_deg: sum(out, 'joints_deg'), transfers_m: +sum(out, 'transfers_m').toFixed(3) };
if (json) { console.log(JSON.stringify({ ok: res.ok, error: res.error, steps: out.map(({ moves, ...o }) => (all ? { ...o, moves } : o)), total }, null, 1)); process.exit(res.ok ? 0 : 1); }

if (!res.ok) console.log(`FAILED at ${res.step}: ${res.error}\n`);
const pad = (s, n) => String(s).padEnd(n), num = (s, n) => String(s).padStart(n);
console.log(`${pad('step', 30)}${num('time s', 8)}${num('tip m', 8)}${num('joints °', 10)}${num('transfers m', 13)}${num('fastest °/s', 13)}`);
for (const o of out) {
  console.log(`${pad(o.step, 30)}${num(o.seconds, 8)}${num(o.tip_m.toFixed(2), 8)}${num(o.joints_deg, 10)}${num(o.transfers_m.toFixed(2), 13)}${num(o.fastest_dps, 13)}${o.quick ? `   ${o.quick} flip(s)` : ''}`);
  if (all) for (const m of o.moves) console.log(`    ${pad(m.cmd, 16)}${num(m.seconds.toFixed(2), 8)}${num(m.tip_m.toFixed(3), 8)}${num(Math.round(m.joints_deg), 10)}${num('', 13)}${num(Math.round(m.fastest_dps), 13)}`);
  for (const r of o.returns) console.log(`    ↩ ${r}`);
  for (const j of o.joins) console.log(`    ⚠ does not join the step before:${j.tool ? ` tool ${j.tool}` : ''}`);
}
console.log(`${pad('all', 30)}${num(total.seconds, 8)}${num(total.tip_m.toFixed(2), 8)}${num(total.joints_deg, 10)}${num(total.transfers_m.toFixed(2), 13)}`);
console.log(`\n${Math.round(100 * total.transfers_m / Math.max(total.tip_m, 1e-9))} % of the tip's travel is transfers (transitTip, moveJointsDeg): getting from one place of work to the next`);
process.exit(res.ok ? 0 : 1);
