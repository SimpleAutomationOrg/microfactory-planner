// The cell without a window: the same planner, physics and step host the
// viewer runs (viewer/planner.js, mj-world.js, cell-host.js), on the same
// scene objects, built here in node with no picture. Steps run to their
// end as fast as they compute.
//
//   const cell = await openCell('demo-application');
//   const res = await cell.run(['pick-place-case']);   // or cell.run(cell.loop)
//
// `res` has the shape of a run in the viewer (scripts/run-step.mjs prints
// either): ok, error, step, ran, log, parts_moved, held, io, tool,
// joints_deg.
//
// What is built here mirrors main() in viewer/app.js — the arm chain and
// its capsules, the flange stack, the mounted tool with its TCP marker,
// the parts and fixtures as posed groups. When that changes, this does:
// the loops test (test/loops.test.mjs) fails if the two drift.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as IK from '../viewer/ik.js';
import { loadCell } from '../viewer/cell-data.js';
import { createHost } from '../viewer/cell-host.js';
import { createMjWorld } from '../viewer/mj-world.js';
import { shapeFromObject } from '../viewer/capsules.js';
import { joinOf, joinLine } from '../viewer/step-order.js';
import { partReport } from '../viewer/agent-run.js';
import { dockedTools } from '../viewer/planner.js';
import { drawSheet } from './drawing.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// (node says that stripping types from the step files is experimental, every time)
const warn = process.emitWarning;
process.emitWarning = (w, ...rest) => { if (!String(w?.message ?? w).includes('stripTypeScriptTypes')) warn.call(process, w, ...rest); };
const FLANGE_IN_WRIST3 = [0, 0, 0.1];        // as in viewer/app.js

const loader = new GLTFLoader();
const glbCache = new Map();
function loadGlb(path) {
  if (!glbCache.has(path)) {
    const buf = readFileSync(ROOT + path);
    glbCache.set(path, new Promise((res, rej) =>
      loader.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', g => res(g.scene), rej)));
  }
  return glbCache.get(path).then(scene => scene.clone());
}
function applyPose(obj, pose) {
  obj.position.fromArray(pose.xyz_m);
  obj.quaternion.setFromEuler(new THREE.Euler(pose.rpy[0], pose.rpy[1], pose.rpy[2], 'ZYX'));
}

let mujoco = null;
async function loadMujoco() {
  mujoco ??= (await import('@mujoco/mujoco')).default();
  return mujoco;
}

/** The steps of an application: [{ id, name, tool }], as the server lists them. */
export function listSteps(app) {
  const dir = `${ROOT}applications/${app}/steps`;
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.ts')).sort().map(f => {
    const src = readFileSync(`${dir}/${f}`, 'utf8');
    const get = key => new RegExp(`^export const ${key}\\s*=\\s*(['"])(.*?)\\1`, 'm').exec(src)?.[2];
    return { id: f.slice(0, -3), name: get('name'), tool: get('tool') };
  });
}

async function importStep(app, id) {
  const src = readFileSync(`${ROOT}applications/${app}/steps/${id}.ts`, 'utf8');
  const js = stripTypeScriptTypes(src, { mode: 'transform' });
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64') + `#${id}-${Date.now()}`);
}

export async function openCell(app, { onLog = () => {}, onReal = () => {} } = {}) {
  const cell = await loadCell(async p => JSON.parse(readFileSync(ROOT + p, 'utf8')), app);
  const mj = await loadMujoco();

  // ---- the scene, as the viewer builds it ----
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  const partNodes = new Map();
  const spins = [], armCapsules = [];
  const base = new THREE.Group();
  applyPose(base, cell.arm.mount_table);
  world.add(base);
  const meshDir = `${cell.robot_dir}arm/meshes/`;
  base.add(await loadGlb(`${meshDir}base_link.glb`));
  let parent = base;
  for (const j of IK.CHAIN) {
    const origin = new THREE.Group();
    applyPose(origin, { xyz_m: j.xyz, rpy: j.rpy });
    parent.add(origin);
    const spin = new THREE.Group();
    origin.add(spin);
    spins.push(spin);
    const mesh = await loadGlb(`${meshDir}${j.link}.glb`);
    spin.add(mesh);
    const cap = shapeFromObject(mesh);
    if (cap) armCapsules.push({ jointIdx: spins.length - 1, ...cap });
    parent = spin;
  }
  const flangeGroup = new THREE.Group();
  flangeGroup.position.fromArray(FLANGE_IN_WRIST3);
  parent.add(flangeGroup);

  async function loadItems(list, parentGroup) {
    for (const it of list ?? []) {
      const holder = new THREE.Group();
      applyPose(holder, it.pose_table ?? it.pose_flange ?? { xyz_m: [0, 0, 0], rpy: [0, 0, 0] });
      if (it.mesh) holder.add(await loadGlb(it.mesh));
      else {
        const ph = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.01));
        ph.position.z = 0.005;
        holder.add(ph);
      }
      if (it.id) partNodes.set(it.id, holder);
      parentGroup.add(holder);
    }
  }
  const fixtures = new THREE.Group(); world.add(fixtures);
  const parts = new THREE.Group(); world.add(parts);
  await loadItems(cell.fixtures, fixtures);
  await loadItems(cell.parts, parts);
  const stack = new THREE.Group(); flangeGroup.add(stack);
  await loadItems(cell.flange_stack, stack);
  const toolHolder = new THREE.Group(); flangeGroup.add(toolHolder);

  // What hangs on the flange with a tool mounted, as shapes for the physics:
  // the flange stack and the tool — the tool as the convex pieces it brings
  // (gripper.json, `collision_pieces`: the solids its model is made of), else
  // as the pieces of its mesh. Worked out once per tool.
  const toolMeshes = new Map(), flangeShapes = new Map();
  const toolMesh = async t => { if (!toolMeshes.has(t.id)) toolMeshes.set(t.id, await loadGlb(t.mesh)); return toolMeshes.get(t.id); };
  let stackShapes = null;
  async function shapesOnFlange(id) {
    if (flangeShapes.has(id)) return flangeShapes.get(id);
    stackShapes ??= stack.children.map(c => shapeFromObject(c)).filter(Boolean);
    const shapes = [...stackShapes];
    const t = cell.tools.find(x => x.id === id);
    if (t?.collision_pieces) shapes.push({ pieces: JSON.parse(readFileSync(ROOT + t.collision_pieces, 'utf8')).pieces });
    else if (t?.mesh) shapes.push(shapeFromObject(await toolMesh(t)));
    flangeShapes.set(id, shapes.filter(Boolean));
    return flangeShapes.get(id);
  }
  let mountedId = null;
  async function mountTool(id) {
    toolHolder.clear();
    mountedId = id;
    const t = cell.tools.find(x => x.id === id);
    if (t?.mesh) toolHolder.add((await toolMesh(t)).clone());
  }
  await mountTool(cell.mounted_tool);

  // the physics holds every tool the steps work with from the start: a tool change then builds nothing
  const stepTools = [...new Set([cell.mounted_tool, cell.changer?.bare_tool_id, ...listSteps(app).map(x => x.tool)].filter(id => cell.tools.some(t => t.id === id)))];
  const toolShapes = new Map();
  for (const id of stepTools) toolShapes.set(id, await shapesOnFlange(id));
  const e = cell.guard.envelope_mm;
  const ext = (cell.guard.wall_extensions_mm?.right_wall ?? 0) / 1000;
  const guardBox = { x0: e.x_min_mm / 1000, x1: e.x_max_mm / 1000 + ext, y0: e.y_min_mm / 1000, y1: e.y_max_mm / 1000, z1: e.z_max_mm / 1000 };
  const mjWorld = await createMjWorld({
    getToolId: () => mountedId, mj, cellData: cell, armCapsules, toolShapes, guardBox,
    loadStlBuffer: async p => { const b = readFileSync(ROOT + p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); },
  });
  const mountTracked = async id => {
    if (id === mountedId) return;
    if (!cell.tools.some(t => t.id === id)) throw new Error(`the step asks for the tool '${id}', which is not one of the application's grippers`);
    await mountTool(id);
    await mjWorld.setTool(await shapesOnFlange(id));
  };

  const log = [];
  const say = m => { log.push(String(m).trim()); onLog(m); };
  IK.setJointLimits(cell.arm.simulate_joint_limits !== false);        // as the viewer does
  const host = createHost({
    cellData: cell, spins, flangeGroup, worldGroup: world, partNodes,
    mountMat: IK.fromXyzRpy(cell.arm.mount_table.xyz_m, cell.arm.mount_table.rpy),
    getToolId: () => mountedId,
    mountTool: id => mountTracked(id),          // a step changing tools at a stand (putTool / takeTool)
    onLog: say,
    onReal,          // the method the running command names for the real robot, null when it ends
    guardBox,
    getMjWorld: () => mjWorld,
  });
  host.setSpeed(1e6);                                   // no one is watching: every motion ends at once
  host.snapJointsDeg(cell.arm.start_deg ?? [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48]);

  // a command is finished by the host's clock: turn it until the step's promise settles
  async function drive(promise) {
    let done = false, err = null;
    promise.then(() => { done = true; }, x => { err = x; done = true; });
    while (!done) { host.update(0.05); await new Promise(r => setImmediate(r)); }
    if (err) throw err;
  }
  const partNow = id => {
    const node = partNodes.get(id);
    world.updateMatrixWorld(true);
    const p = world.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
    return [p.x, p.y, p.z];
  };

  // ---- the scene as something to DRAW (scripts/drawing.mjs drawSheet) ----
  // Pieces in millimetres, table frame, each { pos, idx, color, kind, id }:
  // kind 'table' | 'arm' | 'tool' (the flange stack and the mounted tool) |
  // 'item' (a fixture, a part, a gripper standing in the rack). With
  // `boxes`, every fixture and part is drawn as the BOXES the physics
  // collides with instead of its visual mesh — what MuJoCo sees. A gripper
  // in the rack has no visual here and is always drawn as its boxes.
  const idOf = new Map([...partNodes].map(([id, node]) => [node, id]));
  const boxPiece = (b, m, color, kind, id) => {
    const pos = [], idx = [];
    for (let i = 0; i < 8; i++) {
      const l = [0, 1, 2].map(k => b.center[k] + (i >> k & 1 ? 0.5 : -0.5) * b.size[k]);
      for (let k = 0; k < 3; k++) pos.push((m[4 * k] * l[0] + m[4 * k + 1] * l[1] + m[4 * k + 2] * l[2] + m[4 * k + 3]) * 1000);
    }
    for (const [a, b2, c, d] of [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]) idx.push(a, b2, c, a, c, d);
    return { pos: Float32Array.from(pos), idx: Uint32Array.from(idx), color, kind, id };
  };
  function pieces({ boxes = false, arm = true } = {}) {
    world.updateMatrixWorld(true);
    const toTable = new THREE.Matrix4().copy(world.matrixWorld).invert(), M = new THREE.Matrix4(), v = new THREE.Vector3();
    const rowMajor = node => { M.multiplyMatrices(toTable, node.matrixWorld); const e = M.elements; return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]]; };
    const out = [];
    const meshes = (root, kind, id, skip = () => false) => root.traverse(o => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      for (let a = o; a && a !== root.parent; a = a.parent) if (skip(a)) return;
      M.multiplyMatrices(toTable, o.matrixWorld);
      const src = o.geometry.attributes.position, pos = new Float32Array(src.count * 3);
      for (let i = 0; i < src.count; i++) { v.fromBufferAttribute(src, i).applyMatrix4(M); pos[3 * i] = v.x * 1000; pos[3 * i + 1] = v.y * 1000; pos[3 * i + 2] = v.z * 1000; }
      const idx = o.geometry.index ? Uint32Array.from(o.geometry.index.array) : Uint32Array.from({ length: src.count }, (_, i) => i);
      const c = o.material?.color;
      out.push({ pos, idx, color: c ? [c.r, c.g, c.b] : [0.8, 0.8, 0.8], kind, id });
    });
    const t = cell.table;
    if (t?.min_table_m && t?.max_table_m) out.push(boxPiece({ center: [(t.min_table_m[0] + t.max_table_m[0]) / 2, (t.min_table_m[1] + t.max_table_m[1]) / 2, -0.003], size: [t.max_table_m[0] - t.min_table_m[0], t.max_table_m[1] - t.min_table_m[1], 0.006] },
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], [0.86, 0.87, 0.9], 'table', 'table'));
    if (arm) meshes(base, 'arm', 'arm', o => o === flangeGroup);
    meshes(flangeGroup, 'tool', mountedId, o => idOf.has(o) && (cell.parts ?? []).some(p => p.id === idOf.get(o)));
    const known = mjWorld.getBoxes();
    const TINT = { fixture: [0.62, 0.7, 0.8], part: [0.95, 0.72, 0.4], rack: [0.6, 0.8, 0.65] };
    for (const [kind, list] of [['fixture', cell.fixtures ?? []], ['part', cell.parts ?? []]]) for (const it of list) {
      const node = partNodes.get(it.id);
      if (!node) continue;
      if (boxes && known.has(it.id)) { const m = rowMajor(node); for (const b of known.get(it.id)) out.push(boxPiece(b, m, TINT[kind], 'item', it.id)); }
      else meshes(node, 'item', it.id);
    }
    for (const it of dockedTools(cell, mountedId)) {
      if (!known.has(it.id) || !it.pose_table) continue;
      const m = IK.fromXyzRpy(it.pose_table.xyz_m, it.pose_table.rpy);
      for (const b of known.get(it.id)) out.push(boxPiece(b, m, TINT.rack, 'item', it.id));
    }
    return out;
  }

  // ---- is the layout sound, before anything runs? ----
  // A bad placement otherwise shows up later as something else: a step that
  // "cannot reach", a part that lands on the wrong thing. Looked for here,
  // on the scene as the files describe it:
  //   - two things in the same space (deeper than DEEP: parts rest a little
  //     into what carries them, and that is not a mistake);
  //   - a fixture that is not on the table at all, something under the table
  //     top, or taller than the guard.
  // Returns sentences; none when nothing is wrong. Call it before a run.
  const DEEP = 0.003;
  async function layoutProblems() {
    const out = [];
    const known = mjWorld.getBoxes();
    world.updateMatrixWorld(true);
    const toTable = new THREE.Matrix4().copy(world.matrixWorld).invert(), M = new THREE.Matrix4();
    const matOf = it => {
      const node = partNodes.get(it.id);
      if (!node) return IK.fromXyzRpy(it.pose_table.xyz_m, it.pose_table.rpy);
      M.multiplyMatrices(toTable, node.matrixWorld);
      const e = M.elements;
      return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14], 0, 0, 0, 1];
    };
    const things = [...(cell.fixtures ?? []).map(it => ({ it, kind: 'fixture' })), ...(cell.parts ?? []).map(it => ({ it, kind: 'part' }))]
      .filter(t => known.has(t.it.id))
      .map(t => {
        const m = matOf(t.it), pts = mjWorld.probePoints(t.it.id).map(p => [0, 1, 2].map(k => m[4 * k] * p[0] + m[4 * k + 1] * p[1] + m[4 * k + 2] * p[2] + m[4 * k + 3]));
        const lo = [0, 1, 2].map(k => Math.min(...pts.map(p => p[k]))), hi = [0, 1, 2].map(k => Math.max(...pts.map(p => p[k])));
        return { ...t, id: t.it.id, m, inv: IK.invRigid(m), pts, lo, hi, boxes: known.get(t.it.id) };
      });
    const mm = v => (v * 1000).toFixed(0);

    // where each thing is
    const t = cell.table, g = cell.guard?.envelope_mm;
    for (const a of things) {
      if (a.lo[2] < -DEEP) out.push(`${a.id} reaches ${mm(-a.lo[2])} mm BELOW the table top (its lowest point is at z ${mm(a.lo[2])} mm)`);
      // (hanging over an edge is often meant — a feeder clamped to the side; wholly beside the table is not)
      if (a.kind === 'fixture' && t?.min_table_m && t?.max_table_m
        && (a.hi[0] < t.min_table_m[0] || a.lo[0] > t.max_table_m[0] || a.hi[1] < t.min_table_m[1] || a.lo[1] > t.max_table_m[1]))
        out.push(`${a.id} is not on the table at all (it fills x ${mm(a.lo[0])}..${mm(a.hi[0])}, y ${mm(a.lo[1])}..${mm(a.hi[1])} mm; the table is x ${mm(t.min_table_m[0])}..${mm(t.max_table_m[0])}, y ${mm(t.min_table_m[1])}..${mm(t.max_table_m[1])})`);
      if (g && a.hi[2] * 1000 > g.z_max_mm) out.push(`${a.id} stands ${mm(a.hi[2])} mm tall, through the top of the guard (${g.z_max_mm} mm)`);
    }

    // two things in the same space. Asked of the physics itself, exactly: a
    // second model in which every fixture is a free body like a part (in the
    // model that runs, fixtures are static and are never tested against each
    // other), placed as the scene is now and tested once, without a step.
    const asParts = things.map(a => ({ id: a.id, boxes: a.boxes, pose_table: { xyz_m: [a.m[3], a.m[7], a.m[11]], rpy: [0, 0, 0] } }));
    const probe = await createMjWorld({
      getToolId: () => null, mj, cellData: { ...cell, fixtures: [], parts: asParts, changer: { ...cell.changer, stands: [] } },
      armCapsules: [], toolCapsules: [], loadStlBuffer: async () => { throw new Error('the check needs no mesh'); },
    });
    for (const a of things) probe.setPartPose(a.id, a.m);
    const worst = new Map();
    for (const c of probe.contacts(0, things.map(a => a.id), { partPairs: true })) {
      if (!c.a || !c.b || c.a === c.b || !(c.dist < -DEEP)) continue;
      const key = [c.a, c.b].sort().join('|');
      if (!(worst.get(key) > -c.dist)) worst.set(key, -c.dist);
    }
    const by = new Map(things.map(a => [a.id, a]));
    for (const [key, d] of [...worst].sort()) {
      const [a, b] = key.split('|').map(id => by.get(id));
      if (!a || !b) continue;                       // against the table itself: said above, as "below the table top"
      out.push(`${a.id} and ${b.id} are in the same space: one is ${(d * 1000).toFixed(1)} mm inside the other (${a.kind} ${a.id} at x ${mm(a.m[3])} y ${mm(a.m[7])} z ${mm(a.m[11])}, ${b.kind} ${b.id} at x ${mm(b.m[3])} y ${mm(b.m[7])} z ${mm(b.m[11])} mm)`);
    }
    return out;
  }

  const steps = listSteps(app);
  return {
    cell, steps, loop: cell.loop?.steps ?? [], host, mjWorld, mount: mountTracked, partNow, pieces, layoutProblems,
    get tool() { return mountedId; },
    /**
     * Run these steps back to back, each from where the one before left the arm and the parts.
     * `prepare`: steps done first, to put the scene into the state the first of `ids` expects (a step
     * from the middle of the loop, run alone: viewer/step-order.js stepsBefore). The report is of `ids`;
     * a preparing step that fails ends the run, and the error says which one it was.
     * (`carryOn`: the first step starts where the arm is, not at its own entry — as after a preparation.)
     */
    async run(ids, { prepare = [], carryOn = false } = {}) {
      if (prepare.length) {
        const unknown = ids.filter(id => !steps.some(s => s.id === id));
        if (unknown.length || !ids.length) return this.run(ids);          // said as it always is, before anything is prepared
        const before = await this.run(prepare);
        if (!before.ran) return before;
        if (!before.ok) return { ...before, ran: ids, prepared: prepare, preparing: true, error: `while preparing the scene for ${ids[0]}, ${before.step} failed: ${before.error}` };
        const res = await this.run(ids, { carryOn: true });
        return { ...res, prepared: prepare, seconds: Math.round((res.seconds + before.seconds) * 10) / 10, log: [...prepare.map(id => `prepared: ${id}`), ...(res.log ?? [])].slice(-200) };
      }
      const missing = ids.filter(id => !steps.some(s => s.id === id));
      if (missing.length) return { ok: false, error: `no such step: ${missing.join(', ')} — this application has: ${steps.map(s => s.id).join(', ') || 'none'}` };
      if (!ids.length) return { ok: false, error: 'nothing to run' };
      log.length = 0;
      host.reset();
      const t0 = performance.now();
      let out = { ok: true }, now = null;
      const joins = [];        // where a step did not start where the last one ended (viewer/step-order.js, joinOf)
      try {
        for (const [i, id] of ids.entries()) {
          now = id;
          say(`▶ ${id}`);
          const meta = steps.find(s => s.id === id);
          const mod = await importStep(app, id);
          const entry = mod.entry?.joints_deg;
          if (i === 0 && !carryOn) {
            if (meta.tool) await mountTracked(meta.tool);
            if (entry) host.snapJointsDeg(entry);
          } else {
            const j = joinOf(mountedId, meta);
            if (j) { joins.push({ step: id, ...j }); say(`  ⚠ ${joinLine(id, j)}`); await mountTracked(meta.tool); }
          }
          await drive(mod.default(host.api, host.ctx));
          say(`✓ ${id}`);
        }
      } catch (x) {
        say('✗ ' + x.message);
        out = { ok: false, step: now, error: x.message };
      }
      const moved = (cell.parts ?? []).filter(it => !it.fills).map(it => partReport(it.id, it.pose_table.xyz_m, partNow(it.id))).filter(p => p.moved_mm >= 0.5);
      return { ...out, joins, ran: ids, seconds: Math.round((performance.now() - t0) / 100) / 10, log: log.slice(-200), parts_moved: moved,
        held: host.state.held ?? null, io: { ...(host.state.io ?? {}) }, tool: mountedId, real: host.realNotes(), fills: { ...(host.state.fills ?? {}) },
        joints_deg: spins.map(sp => Math.round(THREE.MathUtils.radToDeg(sp.rotation.z) * 100) / 100), headless: true };
    },
  };
}

/**
 * Draw the cell as it stands now to a PNG (four views at one scale: see
 * drawSheet). Returns the line that says what is where on the sheet.
 *   boxes   fixtures and parts as the boxes the physics collides with
 *   near    ids of parts: a CLOSE-UP of the tool and these parts, without
 *           the arm's links (which would hide them from above)
 */
export function drawCell(cell, outPath, { boxes = false, near = null } = {}) {
  let all = cell.pieces({ boxes, arm: !near });
  if (!near) return drawSheet(all, outPath);
  const span = p => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p.pos[i + k]); hi[k] = Math.max(hi[k], p.pos[i + k]); }
    return { lo, hi };
  };
  const GROW = 40, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const p of all) {
    if (p.kind !== 'tool' && !(p.kind === 'item' && near.includes(p.id))) continue;
    const s = span(p);
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], s.lo[k] - GROW); hi[k] = Math.max(hi[k], s.hi[k] + GROW); }
  }
  if (!(lo[0] < hi[0])) return null;
  lo[2] = Math.max(lo[2], -8);                       // not below the breadboard
  // what reaches into that box, cut to it: a triangle wholly outside is dropped
  all = all.map(p => {
    const idx = [];
    for (let t = 0; t < p.idx.length; t += 3) {
      let inside = true;
      for (let k = 0; k < 3 && inside; k++) {
        const a = p.pos[p.idx[t] * 3 + k], b = p.pos[p.idx[t + 1] * 3 + k], c = p.pos[p.idx[t + 2] * 3 + k];
        if (Math.max(a, b, c) < lo[k] || Math.min(a, b, c) > hi[k]) inside = false;
      }
      if (inside) idx.push(p.idx[t], p.idx[t + 1], p.idx[t + 2]);
    }
    return { ...p, idx: Uint32Array.from(idx) };
  }).filter(p => p.idx.length);
  return drawSheet(all, outPath, { bounds: { lo, hi } });
}
