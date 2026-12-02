// The CAD designer's tools: a model in code becomes a print STEP the mesh
// pipeline reads back with the same bodies and sizes; a STEP is measured
// from its exact surfaces; and geometry is drawn to a picture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const run = (script, ...args) => execFileSync('node', [join(ROOT, 'scripts', script), ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// The CAD tools (build123d) install themselves the first time a part is
// modelled or measured — some hundreds of megabytes from PyPI: a test must
// not be what sets that off. So the tests that need them run where they are
// already in place (.cad/, after any model was built in this folder) and are
// skipped where they are not. Drawing a layout needs none of it.
const CAD = existsSync(join(ROOT, '.cad/.ready'));
const NEEDS_CAD = { skip: !CAD && 'the CAD tools are not installed here (.cad/): build any .model.py once' };
const BOX = (x, y, z) => `Box(${x}, ${y}, ${z}, align=(Align.CENTER, Align.CENTER, Align.MIN))`;
const model = (dir, name, body) => writeFileSync(join(dir, `${name}.model.py`), `from build123d import *\nwith BuildPart() as p:\n${body.split('\n').map(l => '    ' + l).join('\n')}\nbodies = {"${name}": p.part}\n`);

test('a build123d model becomes a STEP with its bodies by name, true bores and its colour — and the mesh pipeline and the measuring tool read it', NEEDS_CAD, () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-step-'));
  try {
    writeFileSync(join(dir, 'nest.model.py'), `from build123d import *

with BuildPart() as nest:
    with BuildSketch():
        RectangleRounded(100, 75, 4)
    extrude(amount=8)
    with Locations((0, 0, 8)):
        Box(60.4, 40.4, 5, align=(Align.CENTER, Align.CENTER, Align.MAX), mode=Mode.SUBTRACT)
    with Locations((37.5, 25, 8)):
        Hole(radius=3.3)

with BuildPart() as pin:
    with Locations((-40, -25, 8)):
        Cylinder(2, 12, align=(Align.CENTER, Align.CENTER, Align.MIN))

bodies = {"nest": (nest.part, (0.2, 0.6, 0.3)), "pin": pin.part}
`);
    const built = run('model-step.mjs', join(dir, 'nest.model.py'));
    // plate (rounded corners) minus the pocket minus the bore
    const volume = (100 * 75 - 16 * (4 - Math.PI)) * 8 - 60.4 * 40.4 * 5 - Math.PI * 3.3 ** 2 * 8;
    const said = Number(built.match(/^nest: 100\.000 x 75\.000 x 8\.000 mm.*volume ([\d.]+) mm3$/m)?.[1]);
    assert.ok(Math.abs(said - volume) < 0.5, `the nest's volume should be ${volume.toFixed(1)} mm3 (both cuts applied), the tool said: ${built}`);
    assert.match(built, /^pin: 4\.000 x 4\.000 x 12\.000 mm, x -42\.000\.\.-38\.000 {2}y -27\.000\.\.-23\.000 {2}z 8\.000\.\.20\.000/m);
    assert.match(readFileSync(join(dir, 'nest.step'), 'utf8'), /CYLINDRICAL_SURFACE/, 'a bore must be a true cylinder in the STEP, not facets');
    const listed = run('step-to-mesh.mjs', join(dir, 'nest.step'), '--list');
    assert.match(listed, /^nest: 100\.000 x 75\.000 x 8\.000 mm/m, 'the body keeps its name and size through the mesh pipeline');
    assert.match(listed, /^pin: /m);
    assert.match(run('inspect-step.mjs', join(dir, 'nest.step')), /bore dia 6\.600 {2}axis \(0\.00, 0\.00, 1\.00\)/, 'the bore is measured from the STEP as modelled');
    // the colour travels into the mesh (stored linear: 0.6 sRGB is about 0.32)
    run('step-to-mesh.mjs', join(dir, 'nest.step'), 'nest', join(dir, 'nest'));
    const glb = readFileSync(join(dir, 'nest.glb')), n = glb.readUInt32LE(12);
    const green = JSON.parse(glb.subarray(20, 20 + n).toString('utf8')).materials[0].pbrMetallicRoughness.baseColorFactor[1];
    assert.ok(Math.abs(green - 0.3185) < 0.01, `the nest's colour did not reach its mesh (green ${green})`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a build123d model that made nothing, broke, or names no bodies is refused in words that say what to change', NEEDS_CAD, () => {
  const dir = mkdtempSync(join(tmpdir(), 'model-step-'));
  const fails = (name, src, re) => {
    writeFileSync(join(dir, name), src);
    assert.throws(() => run('model-step.mjs', join(dir, name)), e => { assert.match(String(e.stderr), re); return true; });
    assert.ok(!existsSync(join(dir, name.replace('.model.py', '.step'))), `${name}: a STEP was written all the same`);
  };
  try {
    fails('gone.model.py', 'from build123d import *\nwith BuildPart() as p:\n    Box(10, 10, 10)\n    Box(20, 20, 20, mode=Mode.SUBTRACT)\nbodies = {"gone": p.part}\n', /body 'gone' is empty .* a cut removed everything/);
    fails('bad.model.py', 'from build123d import *\nwith BuildPart() as p:\n    Box(10, 10, 10)\n    fillet(p.edges(), radius=20)\nbodies = {"x": p.part}\n', /the model raised while building: .*\(line 4: fillet\(p\.edges\(\), radius=20\)\)/);
    fails('none.model.py', 'from build123d import *\nwith BuildPart() as p:\n    Box(10, 10, 10)\n', /end the model with what it made: {2}bodies = /);
    fails('flat.model.py', 'from build123d import *\nwith BuildSketch() as s:\n    Rectangle(10, 10)\nbodies = {"flat": s.sketch}\n', /body 'flat' is empty|not a solid/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('inspect-step measures a bore exactly and says how two parts sit together', NEEDS_CAD, () => {
  const dir = mkdtempSync(join(tmpdir(), 'inspect-step-'));
  try {
    model(dir, 'nest', `${BOX(100, 75, 8)}\nwith Locations((0, 0, 3)):\n    Box(60.4, 40.4, 5, align=(Align.CENTER, Align.CENTER, Align.MIN), mode=Mode.SUBTRACT)\nwith Locations((37.5, 25, 8)):\n    Hole(radius=3.3)`);
    // the part: 0.2 mm clear of the pocket walls, lifted 1 mm off its floor
    model(dir, 'part', `with Locations((0, 0, 4)):\n    ${BOX(60, 40, 10)}`);
    // and one too wide for the pocket
    model(dir, 'wide', `with Locations((0, 0, 4)):\n    ${BOX(62, 40, 10)}`);
    for (const m of ['nest', 'part', 'wide']) run('model-step.mjs', join(dir, `${m}.model.py`));
    const said = run('inspect-step.mjs', join(dir, 'nest.step'), '--fit', join(dir, 'part.step'));
    assert.match(said, /^body 1: 100\.000, 75\.000, 8\.000 mm/m);
    assert.match(said, /bore dia 6\.600 {2}axis \(0\.00, 0\.00, 1\.00\) {2}from \(37\.500, 25\.000, 0\.000\) to \(37\.500, 25\.000, 8\.000\) {2}length 8\.000/, 'the M6 clearance bore: its true diameter, axis and ends');
    assert.match(said, /flat face {2}normal \(0\.00, 0\.00, 1\.00\) {2}at 3\.000 along it/, 'the pocket floor, 3 mm up');
    assert.match(said, /clear: the smallest gap between them is 0\.200 mm/, 'the part sits 0.2 mm clear of the pocket walls');
    const clash = run('inspect-step.mjs', join(dir, 'nest.step'), '--fit', join(dir, 'wide.step'));
    // 0.8 mm too wide each side, over the pocket's 40 mm and the 4 mm of wall above the part's base
    assert.match(clash, /THEY INTERFERE: (\d+\.\d+) mm3/);
    assert.ok(Math.abs(Number(clash.match(/INTERFERE: ([\d.]+)/)[1]) - 2 * 0.8 * 40 * 4) < 0.5, clash);
    // a boss is told from a bore: a pin standing on a plate
    model(dir, 'peg', `${BOX(30, 30, 4)}\nwith Locations((0, 0, 4)):\n    Cylinder(3, 10, align=(Align.CENTER, Align.CENTER, Align.MIN))`);
    run('model-step.mjs', join(dir, 'peg.model.py'));
    assert.match(run('inspect-step.mjs', join(dir, 'peg.step')), /boss dia 6\.000 {2}axis \(0\.00, 0\.00, 1\.00\) {2}from \(0\.000, 0\.000, 4\.000\) to \(0\.000, 0\.000, 14\.000\)/);
    assert.throws(() => run('inspect-step.mjs', join(dir, 'nothing.step')), e => /could not read/.test(String(e.stderr)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const drawn = (said, file) => {
  assert.match(said, /top-left isometric.*top-right top.*One scale: [\d.]+ px per mm/s, 'it says which view is where, and the scale');
  const png = readFileSync(file);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], 'a PNG file');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1520, 1120], 'four 760 x 560 views');
  assert.ok(png.length > 6000, `${file} is ${png.length} bytes: a blank sheet`);
};

test('look draws an application\'s layout to a picture that has something in it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'look-'));
  try {
    drawn(run('look.mjs', 'applications/demo-application', join(dir, 'layout.png')), join(dir, 'layout.png'));
    assert.throws(() => run('look.mjs', join(dir, 'nothing.step'), join(dir, 'x.png')), /could not read/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('look draws a modelled part from its STEP', NEEDS_CAD, () => {
  const dir = mkdtempSync(join(tmpdir(), 'look-'));
  try {
    model(dir, 'p', `${BOX(40, 30, 10)}\nHole(radius=5)`);
    run('model-step.mjs', join(dir, 'p.model.py'));
    drawn(run('look.mjs', join(dir, 'p.step'), join(dir, 'part.png')), join(dir, 'part.png'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
