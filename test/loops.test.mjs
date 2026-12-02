// Every application's loop runs to its end — without the viewer.
//
// scripts/headless-cell.mjs builds the cell in node with the same planner,
// physics and step host the viewer uses, and runs the steps as written. So
// a change to the simulation, the robot or an application that breaks a
// loop fails here, with the viewer's own message, instead of waiting to be
// seen on screen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync, readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openCell, drawCell } from '../scripts/headless-cell.mjs';

const APPS = new URL('../applications/', import.meta.url);
const apps = readdirSync(APPS).filter(a => existsSync(new URL(`${a}/application.json`, APPS))).sort();
let mj = true;
try { await import('@mujoco/mujoco'); } catch { mj = false; }

for (const app of apps) {
  const loop = JSON.parse(readFileSync(new URL(`${app}/application.json`, APPS), 'utf8')).loop?.steps ?? [];
  test(`${app}: the loop runs to its end (${loop.join(', ') || 'no steps'})`, { skip: !mj || !loop.length }, async () => {
    const cell = await openCell(app);
    const res = await cell.run(cell.loop);
    assert.ok(res.ok, `${app}: FAILED at ${res.step}: ${res.error}\n  ${res.log.slice(-8).join('\n  ')}`);
    assert.equal(res.held, null, `${app}: the loop ended with ${res.held} still on the tool`);
    // nothing fell out of the world or sank into the table
    for (const p of res.parts_moved) assert.ok(p.to_m[2] > -0.005 && p.to_m[2] < 0.6, `${app}: ${p.id} ended at z ${(p.to_m[2] * 1000).toFixed(1)} mm`);
  });
}

test('without the viewer a step ends where it ends in the viewer: the case goes from the stack into the holder', { skip: !mj }, async () => {
  // the numbers are what the viewer itself reports for this step (scripts/run-step.mjs demo-application pick-place-case)
  const cell = await openCell('demo-application');
  const res = await cell.run(['pick-place-case']);
  assert.ok(res.ok, res.error);
  assert.equal(res.parts_moved.length, 1);
  const p = res.parts_moved[0];
  assert.equal(p.id, 'front_case_6');
  // (x and y are the holder's own, wherever the layout has it: the numbers were taken with it at x 525.2, y 87.4 mm)
  const holder = cell.cell.fixtures.find(f => f.id === 'holder').pose_table.xyz_m;
  const want = [holder[0], holder[1], 0.0171];
  p.to_m.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.002, `${'xyz'[i]} ${(v * 1000).toFixed(1)} mm, the viewer puts it at ${(want[i] * 1000).toFixed(1)}`));
  // a failure reads as it does in the viewer, and names the step
  const bad = await cell.run(['pick-place-case', 'nope']);
  assert.match(bad.error, /no such step: nope/);
});

// Where there is no viewer (the agent working in a sandbox beside a chat)
// the scene still has to be LOOKED AT: the headless cell hands out what it
// holds as drawable pieces, and they are where the run left things.
test('without the viewer the scene can be drawn: the arm, the tool and every item where the run left it, as meshes or as the physics\' boxes', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const res = await cell.run(['pick-place-case']);
  assert.ok(res.ok, res.error);
  const centre = p => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p.pos[i + k]); hi[k] = Math.max(hi[k], p.pos[i + k]); }
    return lo.map((v, k) => (v + hi[k]) / 2);
  };
  const seen = cell.pieces();
  for (const kind of ['table', 'arm', 'tool', 'item']) assert.ok(seen.some(p => p.kind === kind), `nothing of kind '${kind}' is drawn`);
  for (const p of seen) assert.ok(p.idx.length % 3 === 0 && p.pos.every(Number.isFinite), `${p.id}: not triangles`);
  // the case that was moved is drawn where it now lies (millimetres, table frame) — in the holder, not on the stack
  const moved = seen.filter(p => p.id === 'front_case_6');
  assert.ok(moved.length, 'the moved part is not drawn');
  const c = centre(moved[0]), holder = centre(seen.find(p => p.id === 'holder'));
  assert.ok(Math.hypot(c[0] - holder[0], c[1] - holder[1]) < 3, `the case is drawn ${Math.hypot(c[0] - holder[0], c[1] - holder[1]).toFixed(1)} mm from the holder it lies in`);
  // a gripper standing in the rack has no visual here: it is drawn as its boxes, so the rack is not empty
  assert.ok(seen.some(p => p.kind === 'item' && cell.cell.tools.some(t => t.id === p.id && t.id !== cell.tool)), 'the grippers in the rack are not drawn');
  // as the physics has it: every fixture and part is boxes (8 corners each), in the same places
  const boxes = cell.pieces({ boxes: true });
  const caseBoxes = boxes.filter(p => p.id === 'front_case_6');
  assert.ok(caseBoxes.length > 1 && caseBoxes.every(p => p.pos.length === 24), 'with boxes, a part is its collision boxes');
  const lo = Math.min(...caseBoxes.flatMap(p => [...p.pos].filter((_, i) => i % 3 === 0))), hi = Math.max(...caseBoxes.flatMap(p => [...p.pos].filter((_, i) => i % 3 === 0)));
  assert.ok(Math.abs((lo + hi) / 2 - c[0]) < 2, 'the boxes of a part are not where its mesh is drawn');
  assert.ok(!cell.pieces({ arm: false }).some(p => p.kind === 'arm'));

  const dir = mkdtempSync(join(tmpdir(), 'mf-shot-'));
  try {
    const note = drawCell(cell, join(dir, 'whole.png'));
    assert.match(note, /isometric.*top.*front.*right.*px per mm/s);
    assert.deepEqual([...readFileSync(join(dir, 'whole.png')).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'not a PNG');
    const close = drawCell(cell, join(dir, 'close.png'), { near: ['front_case_6'] });
    const scale = t => Number(/([\d.]+) px per mm/.exec(t)[1]);
    assert.ok(scale(close) > scale(note) * 1.5, 'the close-up is not closer');
    assert.equal(drawCell(cell, join(dir, 'none.png'), { near: [] }) === null, false, 'a close-up with no part named still frames the tool');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('scripts/scene.mjs measures the scene a run leaves, lists what touches what, and says where its picture is', { skip: !mj }, () => {
  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  const out = execFileSync('node', ['scripts/scene.mjs', 'demo-application', 'front_case_6', '--run', 'pick-place-case', '--contacts'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  assert.match(out, /^after pick-place-case \(done\):/);
  assert.match(out, /part front_case_6[^\n]*:\n {2}top centre \(\d+\.\d, \d+\.\d, \d+\.\d\) mm/);
  assert.match(out, /front_case_6 — holder: \d+ points?/, 'the case lies in the holder: the two touch');
  assert.match(out, /holding: nothing/);
  // a step that does not exist is said, with exit code 2 and no measurement
  assert.throws(() => execFileSync('node', ['scripts/scene.mjs', 'demo-application', '--run', 'no-such-step'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    e => e.status === 2 && /no such step: no-such-step/.test(e.stderr));
});

// ---- what a run would do differently on the real robot (viewer/real-notes.js) ----

test('a step names the method the real robot would use, and nothing else is said: the insertion into the holder is force-guided', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const res = await cell.run(['pick-place-case']);
  assert.ok(res.ok, res.error);
  // the step looks parts up, grasps and descends by touch: none of that is noted — only what it names
  assert.deepEqual(res.real.map(n => [n.use, n.at]), [['force-guided insertion', 'moveUntilTouch']]);
  assert.match(res.real[0].why, /pocket/);
  // the note is on the insertion alone: the way down to the pocket is a move of its own, before it
  const at = res.log.findIndex(l => /on the real robot: force-guided insertion/.test(l));
  assert.ok(at > 0 && /^moveTipBy \[0, 0, -80\] mm/.test(res.log.slice(0, at).reverse().find(l => /^move/.test(l)) ?? ''), 'the insertion is not split from the descent to the pocket');
  assert.equal(res.log.filter(l => /on the real robot/.test(l)).length, 1);
  // a second run starts its notes afresh; a step that names nothing shows nothing
  const again = await cell.run(['drop-demo']);
  assert.deepEqual(again.real, []);
});

test('real notes: a string or { use, why }; nothing when left out or false; listed once per run, shown while its command runs and taken down when it ends', async () => {
  const { makeRealNotes, realNote, realHeadline, realLine } = await import('../viewer/real-notes.js');
  assert.deepEqual(realNote('visual servoing'), { use: 'visual servoing', why: '' });
  assert.deepEqual(realNote({ use: ' force-guided insertion ', why: 'tight' }), { use: 'force-guided insertion', why: 'tight' });
  assert.equal(realNote(undefined), null);
  assert.equal(realNote(false), null);
  assert.throws(() => realNote({ why: 'no use' }), /real:/);
  assert.throws(() => realNote(42), /real:/);
  assert.equal(realHeadline({ use: 'force-guided insertion' }), 'Force-guided insertion', 'the phrase on the screen is the method alone');
  assert.equal(realLine({ use: 'a pull test', why: 'x' }), 'on the real robot: a pull test — x');
  const told = [], shown = [];
  const notes = makeRealNotes({ tell: n => told.push(n.use), show: n => shown.push(n ? n.use : null) });
  notes.begin('a pull test', 'moveTip'); notes.end();
  notes.begin(undefined, 'grasp'); notes.end();              // a command with nothing to say: nothing shown, nothing taken down
  notes.begin('a pull test', 'moveTipBy'); notes.end();      // the same note again: shown again, listed once
  assert.deepEqual(told, ['a pull test']);
  assert.deepEqual(shown, ['a pull test', null, 'a pull test', null]);
  assert.deepEqual(notes.list().map(n => n.at), ['moveTip']);
  notes.begin('visual servoing', 'moveTip'); notes.clear();  // a run cut short takes the note down
  assert.deepEqual(shown.slice(-2), ['visual servoing', null]);
  assert.deepEqual(notes.list(), []);
});

test('the host shows a command\'s note while that command runs and takes it down when it ends', { skip: !mj }, async () => {
  const shown = [];
  const cell = await openCell('demo-application', { onReal: n => shown.push(n ? n.use : null) });
  const res = await cell.run(['pick-place-case', 'pick-place-back-case']);
  assert.ok(res.ok, res.error);
  // once per insertion — shown, then taken down — and listed once in the report
  assert.deepEqual(shown, ['force-guided insertion', null, 'force-guided insertion', null]);
  assert.equal(res.real.length, 1);
});

// ---- material that arrives during a run: the `fill` option (viewer/cell-host.js) ----

test('the fill option names a part that fills: any other part is refused, by name', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const { api } = cell.host;
  // a part that is not a fill part is refused, by name
  await assert.rejects(api.waitMs(10, { fill: { part: 'front_case_1', to: 1 } }), /not a part that fills/);
  assert.deepEqual(cell.host.state.fills, {});
});

// ---- the arm against itself: MuJoCo's own contacts between the arm's links, flange stack and tool ----

test('the arm is checked against itself: a move that folds the tool into its own upper arm is refused, ordinary work never comes near', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const pl = cell.host.planner, rad = d => d * Math.PI / 180;
  const HOME = [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48].map(rad);
  const own = hits => hits.filter(h => /^the arm's own/.test(h.item));
  // watch the whole demo loop: no two parts of the arm within 8 mm of each other (the wrist's own links pass
  // at about 16 mm in ordinary work — real shapes, not capsules)
  let seen = 0;
  const update = cell.host.update;
  cell.host.update = dt => { update(dt); seen += own(cell.host.collisionsNow(0.008)).length; };
  const res = await cell.run(cell.loop);
  cell.host.update = update;
  assert.ok(res.ok, res.error);
  assert.equal(seen, 0, 'during the demo loop two parts of the arm came within 8 mm of each other');
  // a posture seen in a real run before this check existed: elbow turned over, the tool deep inside the upper arm
  const folded = [-50.6, -182.9, 113.6, -200.9, 90, 106.7].map(rad);
  const inside = own(pl.configHits(folded, new Set()));
  assert.ok(inside.length && Math.min(...inside.map(h => h.dist)) < -0.01, `the folded arm should be inside itself: ${JSON.stringify(inside)}`);
  const hit = pl.pathHit([HOME, folded], []);
  assert.ok(hit && /the arm's own/.test(hit.item), `the move into its own arm was not refused: ${JSON.stringify(hit)}`);
  // neighbouring links, and the tool against the wrist it hangs on, are never reported
  assert.equal(own(pl.configHits(HOME, new Set(), null, 0.008)).length, 0);
  // and it can be switched off by name, for whoever must
  assert.equal(pl.pathHit([folded, folded.map((v, i) => v + (i === 5 ? 0.01 : 0))], ['arm']), null);
});

// ---- one step of the loop, run alone from a PREPARED scene (the viewer's ▶ on a row; run-step.mjs --prepared) ----

test('a step from the middle of the loop runs alone from a prepared scene: the steps before it are done first, and it ends as it does in the whole loop', { skip: !mj }, async () => {
  const { stepsBefore } = await import('../viewer/step-order.js');
  const LOOP = ['pick-place-case', 'pick-place-back-case', 'drop-demo'];
  // what is prepared: the loop's steps before it — nothing for the first step, nor for a step that is not in the loop
  assert.deepEqual(stepsBefore(LOOP, 'drop-demo'), ['pick-place-case', 'pick-place-back-case']);
  assert.deepEqual(stepsBefore(LOOP, 'pick-place-back-case'), ['pick-place-case']);
  assert.deepEqual(stepsBefore(LOOP, 'pick-place-case'), []);
  assert.deepEqual(stepsBefore(LOOP, 'lift-back-case'), []);
  assert.deepEqual(stepsBefore(undefined, 'x'), []);

  const whole = await (await openCell('demo-application')).run(LOOP);
  assert.ok(whole.ok, whole.error);
  const cell = await openCell('demo-application');
  assert.deepEqual(cell.loop, LOOP, 'this test is written for the demo loop as it was');
  const res = await cell.run(['drop-demo'], { prepare: stepsBefore(cell.loop, 'drop-demo') });
  assert.ok(res.ok, `FAILED at ${res.step}: ${res.error}`);
  // the report is the step's own: what ran, its log (the preparation is one line each), its notes
  assert.deepEqual(res.ran, ['drop-demo']);
  assert.deepEqual(res.prepared, ['pick-place-case', 'pick-place-back-case']);
  assert.deepEqual(res.log.slice(0, 3), ['prepared: pick-place-case', 'prepared: pick-place-back-case', '▶ drop-demo']);
  assert.deepEqual(res.real, [], 'the notes of the steps that prepared the scene are not this step\'s');
  // and the scene ends as the whole loop leaves it: every part that moved, where it moved to
  assert.deepEqual(res.parts_moved.map(p => p.id).sort(), whole.parts_moved.map(p => p.id).sort());
  assert.ok(res.parts_moved.length >= 3, 'the two cases in the holder and the dropped one');
  for (const p of res.parts_moved) {
    const w = whole.parts_moved.find(x => x.id === p.id);
    assert.ok(Math.hypot(...p.to_m.map((v, i) => v - w.to_m[i])) < 0.0005, `${p.id} ends at ${p.to_m}, in the whole loop at ${w.to_m}`);
  }
  assert.deepEqual(res.joints_deg, whole.joints_deg);
  assert.equal(res.held, whole.held);

  // the first step of the loop needs nothing: it runs as it always does
  const first = await (await openCell('demo-application')).run(['pick-place-case'], { prepare: stepsBefore(LOOP, 'pick-place-case') });
  assert.ok(first.ok && !first.prepared, first.error);
  // a step that does not exist is said before anything is prepared
  const none = await cell.run(['nope'], { prepare: ['pick-place-case'] });
  assert.match(none.error, /no such step: nope/);
  assert.equal(none.ran, undefined);
});

test('a preparing step that fails ends the run there: the error names it and the step that was to run, which does not start', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const grasp = cell.host.api.grasp;
  cell.host.api.grasp = async () => { throw new Error('the cup lost the part'); };
  const res = await cell.run(['pick-place-back-case'], { prepare: ['pick-place-case'] });
  cell.host.api.grasp = grasp;
  assert.equal(res.ok, false);
  assert.equal(res.step, 'pick-place-case');
  assert.equal(res.preparing, true);
  assert.match(res.error, /^while preparing the scene for pick-place-back-case, pick-place-case failed: the cup lost the part$/);
  assert.deepEqual(res.ran, ['pick-place-back-case']);
  assert.ok(!res.log.some(l => /▶ pick-place-back-case/.test(l)), 'the step itself must not start');
  assert.ok(res.log.some(l => /✗ the cup lost the part/.test(l)), 'the log is the failed preparation\'s');
});

test('run-step.mjs --prepared --headless runs one step of the loop from a prepared scene, and says what was done first', { skip: !mj }, () => {
  const ROOT = fileURLToPath(new URL('..', import.meta.url));
  const run = (...a) => execFileSync('node', ['scripts/run-step.mjs', 'demo-application', ...a], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(run('pick-place-back-case', '--headless', '--prepared'), /^DONE: pick-place-back-case \([\d.]+ s\) — without the viewer — from a prepared scene \(done first: pick-place-case\)/);
  assert.match(run('pick-place-case', '--headless', '--prepared'), /^DONE: pick-place-case[^\n]*\n\(nothing was prepared: pick-place-case is the first step of the loop\)/);
  // the loop prepares itself
  assert.throws(() => run('--loop', '--headless', '--prepared'), e => e.status === 2 && /--prepared is for steps run alone/.test(e.stderr));
});

// ---- steps join: a step starts where the one before it ended (viewer/step-order.js, joinOf) ----

test('steps run back to back are one motion: a step starts where the last one ended, and a tool nobody changed is named', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const res = await cell.run(cell.loop);
  assert.ok(res.ok, res.error);
  assert.deepEqual(res.joins, [], `the demo loop's steps should join: ${JSON.stringify(res.joins)}`);
  // no step goes back to a neutral pose between two others: the arm is not moved by the runner, and a step
  // does not end with a joint move home
  assert.ok(!res.log.some(l => /^moveJointsDeg/.test(l)), 'a step of the demo loop still returns to its entry');
  // what the run cost is kept, move by move
  assert.ok(cell.host.state.motions.length > 5 && cell.host.state.motions.every(m => m.seconds >= 0 && m.tip_m >= 0));
});

test('joinOf: the same tool on the arm is a join, wherever the arm is; another tool is named', async () => {
  const { joinOf, joinLine } = await import('../viewer/step-order.js');
  assert.equal(joinOf('cup', { tool: 'cup' }), null);
  assert.equal(joinOf('cup', {}), null, 'a step that names no tool works with whatever is there');
  assert.deepEqual(joinOf('cup', { tool: 'gripper' }), { tool: 'cup -> gripper' });
  assert.deepEqual(joinOf(null, { tool: 'gripper' }), { tool: 'none -> gripper' });
  assert.match(joinLine('fill', { tool: 'a -> b' }), /fill works with another tool than the one on the arm.*\(a -> b\)/);
});

test('a step changes tools at a stand: putTool and takeTool only with the flange at the dock, and the physics follows', { skip: !mj }, async () => {
  const cell = await openCell('demo-application');
  const { host } = cell, api = host.api, rad = d => d * Math.PI / 180;
  const tools = cell.cell.changer.stands.map(s => s.tool_id).filter(Boolean);
  assert.ok(tools.length >= 2, 'the demo needs two racked tools for this');
  const [a, b] = tools;
  await cell.mount(a);
  // away from the stand: refused, saying how far
  await assert.rejects(api.putTool(), /the flange is not at .*'s dock \(.* mm and .*° away\)/);
  await assert.rejects(api.takeTool(b), new RegExp(`still carries ${a}`));
  // at the dock (the arm put there): the tool is left, the arm is bare
  // (the arm is PUT at a dock here — solved, not moved: this test is about the tool change, not the way there)
  const IK = await import('../viewer/ik.js');
  const HOME_Q = [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48].map(rad);
  const mount = IK.fromXyzRpy(cell.cell.arm.mount_table.xyz_m, cell.cell.arm.mount_table.rpy);
  const at = id => {
    const q = IK.ikNear(IK.mul(IK.invRigid(mount), host.ctx.stand(id).tip(0)), HOME_Q, { freeSpin: false, tcp: host.planner.toolTcp() });
    host.snapJointsDeg(q.map(v => v * 180 / Math.PI));
  };
  at(a);
  await api.putTool();
  assert.equal(host.toolId(), cell.cell.changer.bare_tool_id);
  await assert.rejects(api.putTool(), /no tool on the arm/);
  // the bare changer at the other stand takes that tool; at the wrong stand it does not
  await assert.rejects(api.takeTool(b), /not at .*'s dock/);
  at(b);
  await api.takeTool(b);
  assert.equal(host.toolId(), b);
  // the stand helper: `out` is along the stand's own open side
  const s = host.ctx.stand(b), d = s.tip(0), o = s.tip(0, 0.1);
  assert.ok(Math.abs(Math.hypot(o[3] - d[3], o[7] - d[7]) - 0.1) < 1e-9 && Math.abs(o[11] - d[11]) < 1e-9);
  await assert.rejects(async () => host.ctx.stand('no-such-tool'), /has no stand/);
});
