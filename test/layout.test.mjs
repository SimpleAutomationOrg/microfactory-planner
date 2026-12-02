// What an agent with no viewer is told when a placement or a pose is wrong
// (scripts/scene.mjs, scripts/run-step.mjs --headless): a bad layout is said
// before anything runs, in so many words, and a pose the arm cannot take
// says where the tip was asked to go.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
let mj = true;
try { await import('@mujoco/mujoco'); } catch { mj = false; }

test('a bad placement is said before anything runs; a sound layout is not complained about; an unreachable pose says where', { skip: !mj, timeout: 120_000 }, () => {
  // a folder of its own (the scripts work on the folder they are in), with the starter in it
  const dir = mkdtempSync(join(tmpdir(), 'mf-layout-'));
  const run = (...args) => spawnSync('node', args, { cwd: dir, encoding: 'utf8' });
  try {
    for (const d of ['scripts', 'viewer', 'cell_fr3']) execFileSync('cp', ['-R', join(ROOT, d), join(dir, d)]);
    execFileSync('cp', [join(ROOT, 'package.json'), join(dir, 'package.json')]);
    execFileSync('ln', ['-s', join(ROOT, 'node_modules'), join(dir, 'node_modules')]);
    const app = join(dir, 'applications/cell');
    mkdirSync(join(dir, 'applications'));
    execFileSync('cp', ['-R', join(ROOT, 'applications/demo-application'), app]);
    const original = readFileSync(join(app, 'layout.json'), 'utf8');
    const place = change => { const l = JSON.parse(original); change(id => [...l.fixtures, ...l.parts].find(f => f.id === id).pose_table); writeFileSync(join(app, 'layout.json'), JSON.stringify(l, null, 1)); };

    // the starter as it is: nothing to say (a feeder hanging over the table's edge is meant; parts rest a little into what carries them)
    const sound = run('scripts/scene.mjs', 'cell', 'holder');
    assert.equal(sound.status, 0, sound.stdout + sound.stderr);
    assert.ok(!/LAYOUT/.test(sound.stdout), `a sound layout was complained about:\n${sound.stdout}`);
    assert.match(sound.stdout, /fixture holder [^\n]*:\n {2}top centre \(/);

    // the holder set into the north stack, the button plate beside the table, the PCB tray sunk into it
    place(at => {
      const stack = at('stack_north').xyz_m;
      at('holder').xyz_m = [stack[0], stack[1], 0]; at('holder_plate').xyz_m = [stack[0], stack[1], 0];
      at('button_plate').xyz_m = [0.1, 0.1, 0];
      at('pcb_tray').xyz_m[2] -= 0.08;
    });
    const bad = run('scripts/scene.mjs', 'cell');
    assert.match(bad.stdout, /^LAYOUT — \d+ things are wrong with what stands where:/);
    assert.match(bad.stdout, /holder(_plate)? and stack_north are in the same space: one is \d+\.\d mm inside the other/);
    assert.match(bad.stdout, /button_plate is not on the table at all \(it fills x [-\d]+\.\.[-\d]+, y [-\d]+\.\.[-\d]+ mm; the table is x 300\.\.1200, y 0\.\.600\)/);
    assert.match(bad.stdout, /pcb_tray reaches \d+ mm BELOW the table top/);

    // a grasp asked for on the case's other face: the refusal says where the tip was sent, and which way it pointed
    writeFileSync(join(app, 'layout.json'), original);
    const step = join(app, 'steps/pick-place-case.ts');
    const src = readFileSync(step, 'utf8');
    assert.ok(src.includes('ctx.h.suctionGrasp(part, 0.06)'), 'the starter\'s step no longer reads as this test expects');
    writeFileSync(step, src.replace('ctx.h.suctionGrasp(part, 0.06)', "ctx.h.suctionGrasp(part, 0.06, '+z')"));
    const went = run('scripts/run-step.mjs', 'cell', 'pick-place-case', '--headless', '--json');
    const res = JSON.parse(went.stdout);
    assert.equal(res.ok, false, 'the cases lie face down: their other face cannot be reached');
    assert.match(res.error, /transitTip asked the tool tip to x \d+ y \d+ z -?\d+ mm \(table frame\), pointing (UP — from below|sideways|down)/);
    assert.match(res.error, /\d+ mm out from the arm's base and \d+ mm (above|below) it/);
    assert.ok(!existsSync(join(dir, 'dist')), 'nothing is compiled by looking');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
