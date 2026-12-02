import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createFilm } from './film.js';
import { createStyles } from './style.js';
import { CHAIN } from './ik.js';
import * as IK from './ik.js';
import { createHost } from './cell-host.js';
import { shapeFromObject } from './capsules.js';
import { createMjWorld } from './mj-world.js';
import { dockedTools } from './planner.js';
import { loadCell } from './cell-data.js';
import { createStepsPanel } from './steps-panel.js';
import { pollFetch } from './poll.js';
import { startAgentRuns, partReport } from './agent-run.js';
import { realHeadline } from './real-notes.js';
import { joinOf, joinLine } from './step-order.js';
import { ask, choose, tell } from './dialogs.js';

// When the page runs with no computer behind it (an artifact: viewer/share.js
// loads us there), the "server" is the page itself, with no folder and no
// terminal, and share.js sets this up first: { saveFile(name, blob) -> where
// it was saved, original(id), resetApplication(id), fixed }. In a browser,
// served by serve.py, it is undefined.
// the panel for debugging the viewer itself (joints, what is shown, the tool) is not part of the page: ?debug shows it
if (new URLSearchParams(location.search).has('debug')) document.body.classList.add('debug');
const pageHost = window.microfactoryHost ?? null;
const pageOnly = !!pageHost;
import { physicalKey, shortcutKey, flyDirection, FLY_KEYS } from './keys.js';

// The status line. While the cell is still loading, the same words stand in the middle of the
// view, on the loading card (#loading): the small line in the corner is easy to miss, and a
// step pressed before the physics is in runs nothing.
const status = m => {
  document.getElementById('status').textContent = m;
  if (!document.body.classList.contains('ready')) {
    const t = document.getElementById('loadingText');
    if (t) t.textContent = String(m).replace(/…$/, '');
  }
  return m;
};
// the cell is in (or could not be brought in): the card goes, and the dock answers
const loaded = (failed = null) => {
  document.body.classList.add('ready');
  const card = document.getElementById('loading');
  if (!card) return;
  if (failed) { card.classList.add('failed'); document.getElementById('loadingText').textContent = failed; }
  else card.hidden = true;
};

// ---------- renderer / scene ----------
// (a recorder asks for every drawn frame to be KEPT on the canvas: otherwise the canvas hands its picture over
// and takes back an older one, and a photograph of the page catches now the new frame, now one from two frames
// ago — a recording that blinks. scripts/film.mjs sets this before the page loads.)
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!window.MICROFACTORY_KEEP_FRAME });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
// the simulation fills #app: the window above the steps dock
const appEl = document.getElementById('app');
const viewW = () => appEl.clientWidth, viewH = () => appEl.clientHeight;
// a pointer event's place in the view, -1..1 each way (the view does not
// start at the window's corner: panels sit beside it)
const viewPoint = ev => {
  const b = appEl.getBoundingClientRect();
  return new THREE.Vector2((ev.clientX - b.left) / b.width * 2 - 1, -((ev.clientY - b.top) / b.height) * 2 + 1);
};
renderer.setSize(viewW(), viewH());
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
appEl.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x11161c);

const camera = new THREE.PerspectiveCamera(45, viewW() / viewH(), 0.02, 60);
camera.position.set(0.0, 1.05, 1.75);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0.68, 0.28, -0.30);
controls.enableDamping = true;
window.view = { camera, controls, scene };   // console/debug access

// ---------- fly camera: WASD ----------
// All relative to the camera: W/S up and down the screen, A/D left and
// right, E/Q forward and back along the view direction, Shift for fast. The orbit pivot travels with the camera while you fly, and
// the next mouse drag re-anchors it on the surface at the centre of the
// view — so after flying, dragging always orbits around what you are
// looking at (not around an invisible point somewhere behind it). Speed
// scales with distance to the pivot: close to a part you creep, far out
// you cross the cell quickly.
const flyKeys = new Set();
let flyFast = false;
let flyFocus = null;              // the selected part's node, for F
let flyMoved = false;             // flown since the pivot was last anchored
const HOME_EYE = new THREE.Vector3(0, 1.05, 1.75);
const HOME_AT = new THREE.Vector3(0.68, 0.28, -0.30);
export function setFlyFocus(node) { flyFocus = node; }

// F: frame the selected part, or fly home when nothing is selected —
// the way back after flying off into the void
function frameView() {
  if (flyFocus) {
    const box = new THREE.Box3().setFromObject(flyFocus);
    if (!box.isEmpty()) {
      const c = box.getCenter(new THREE.Vector3());
      const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.02);
      const dir = camera.getWorldDirection(new THREE.Vector3());
      controls.target.copy(c);
      camera.position.copy(c).addScaledVector(dir, -(r * 3 + 0.12));
      return;
    }
  }
  camera.position.copy(HOME_EYE);
  controls.target.copy(HOME_AT);
}

addEventListener('keydown', ev => {
  flyFast = ev.shiftKey;
  const k = shortcutKey(ev);       // null while typing in a field
  if (k === 'f') { ev.preventDefault(); frameView(); flyMoved = false; return; }
  if (!FLY_KEYS.has(k)) return;
  ev.preventDefault();
  flyKeys.add(k);
});
addEventListener('keyup', ev => {
  flyFast = ev.shiftKey;
  flyKeys.delete(physicalKey(ev));
});
addEventListener('blur', () => { flyKeys.clear(); flyFast = false; });

// Re-anchor the orbit pivot on whatever is at the centre of the view.
// The pivot only slides ALONG the view direction, so the picture does
// not move — only what the next drag turns around.
const anchorRay = new THREE.Raycaster();
// centre first, then rings further out: the centre of the view is often
// a gap (between two arm links, past a part's edge)
const ANCHOR_RAYS = [[0, 0]];
for (const r of [0.12, 0.25, 0.4])
  for (let k = 0; k < 8; k++) ANCHOR_RAYS.push([r * Math.cos(k * Math.PI / 4), r * Math.sin(k * Math.PI / 4)]);
function anchorPivot() {
  flyMoved = false;
  camera.updateMatrixWorld();
  camera.getWorldDirection(flyFwd);
  // a mesh is only "there" if every group above it is shown too (the
  // debug overlays are hidden by their parent) and it is not see-through
  const shown = o => { for (; o; o = o.parent) if (!o.visible) return false; return true; };
  for (const [nx, ny] of ANCHOR_RAYS) {
    anchorRay.setFromCamera(new THREE.Vector2(nx, ny), camera);
    const hit = anchorRay.intersectObjects(scene.children, true).find(h =>
      h.object.isMesh && shown(h.object) && !h.object.material?.transparent);
    if (!hit) continue;
    // depth of that surface ALONG the view direction
    const depth = hit.point.sub(camera.position).dot(flyFwd);
    controls.target.copy(camera.position).addScaledVector(flyFwd, Math.min(Math.max(depth, 0.05), 4));
    return;
  }
  // nothing in view at all: leave the pivot where it travelled to
}
// clicking into the 3D view takes the keyboard back from whatever field
// had it (a dropdown, a field) — otherwise the fly keys stay dead
renderer.domElement.addEventListener('pointerdown', () => {
  const a = document.activeElement;
  if (a && a !== document.body) a.blur();
}, { capture: true });
// capture phase: anchored before OrbitControls starts its drag or zoom
for (const type of ['pointerdown', 'wheel'])
  renderer.domElement.addEventListener(type, () => { if (flyMoved) anchorPivot(); }, { capture: true, passive: true });

const flyFwd = new THREE.Vector3(), flyRight = new THREE.Vector3(), flyStep = new THREE.Vector3();
function updateFly(dt) {
  if (!flyKeys.size) return;
  camera.getWorldDirection(flyFwd);
  flyRight.crossVectors(flyFwd, camera.up).normalize();
  flyStep.fromArray(flyDirection(flyKeys, flyFwd.toArray(), flyRight.toArray()));
  if (flyStep.lengthSq() < 1e-9) return;
  // 0.4 x the orbit distance per second: ~2 s to cross the cell from
  // the default view, and a crawl once you are nose-up to a part
  const near = Math.min(Math.max(camera.position.distanceTo(controls.target), 0.15), 2.5);
  flyStep.normalize().multiplyScalar(near * 0.4 * (flyFast ? 3 : 1) * dt);
  camera.position.add(flyStep);
  controls.target.add(flyStep);       // the pivot travels with the camera
  flyMoved = true;
}

const hemi = new THREE.HemisphereLight(0xbcd0e8, 0x20262e, 1.0);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
// The light's SHADOW is fitted to the cell: aimed at its middle, as wide as the cell and no wider, and as deep
// as from just above the arm's reach to just under the table. Left at three.js's defaults (500 m deep, aimed at
// the origin) the table lay at the limit of the shadow's depth precision: it shaded itself in blocky patches, and
// the patches came and went from frame to frame (a flicker over the whole table).
const SUN_AT = new THREE.Vector3(0.6, 0.15, -0.3), SUN_DIR = new THREE.Vector3(1.5, 3.0, 1.2).normalize(), SUN_FAR = 3.2;
sun.position.copy(SUN_AT).addScaledVector(SUN_DIR, SUN_FAR);
sun.target.position.copy(SUN_AT);
scene.add(sun.target);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -1.0; sun.shadow.camera.right = 1.0;
sun.shadow.camera.top = 1.0; sun.shadow.camera.bottom = -1.0;
sun.shadow.camera.near = SUN_FAR - 1.4; sun.shadow.camera.far = SUN_FAR + 1.2;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.0015;
scene.add(sun);
const fill = new THREE.DirectionalLight(0x8fb4ff, 0.5);
fill.position.set(-1.5, 1.2, -1.5);
scene.add(fill);

// Everything in the repo is z-up (table frame); three.js is y-up.
const world = new THREE.Group();
world.rotation.x = -Math.PI / 2;
scene.add(world);

// ---------- helpers ----------
function applyPose(obj, pose) {
  obj.position.fromArray(pose.xyz_m);
  obj.quaternion.setFromEuler(new THREE.Euler(pose.rpy[0], pose.rpy[1], pose.rpy[2], 'ZYX'));
}

const loader = new GLTFLoader();
const loadGlb = url => new Promise((res, rej) => loader.load(url, g => res(g.scene), undefined, rej));

function tagShadows(obj, name) {
  obj.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  if (name) obj.userData.itemName = name;
}

// ---------- static cell dressing ----------
function buildTable(table) {
  const [sx, sy] = table.size_m;
  const [x0, y0] = table.min_table_m;
  const t = 0.0128;
  const plate = new THREE.Mesh(
    new THREE.BoxGeometry(sx, sy, t),
    new THREE.MeshStandardMaterial({ color: 0x343c46, roughness: 0.85, metalness: 0.25 })
  );
  plate.position.set(x0 + sx / 2, y0 + sy / 2, -t / 2);
  plate.receiveShadow = true;
  plate.userData.itemName = 'MB6090 breadboard plate';
  plate.userData.styleRole = 'table';
  world.add(plate);

  const dot = new THREE.CircleGeometry(0.003, 10);
  const mat = new THREE.MeshBasicMaterial({ color: 0x1c2229 });
  const nx = Math.floor(sx / table.hole_pitch_m), ny = Math.floor(sy / table.hole_pitch_m);
  const holes = new THREE.InstancedMesh(dot, mat, nx * ny);
  const m = new THREE.Matrix4();
  let i = 0;
  for (let ix = 0; ix < nx; ix++)
    for (let iy = 0; iy < ny; iy++)
      holes.setMatrixAt(i++, m.makeTranslation(
        x0 + table.first_hole_m + ix * table.hole_pitch_m,
        y0 + table.first_hole_m + iy * table.hole_pitch_m, 0.0004));
  holes.userData.styleRole = 'holes';
  world.add(holes);
}

function buildGuard(guard) {
  const g = new THREE.Group();
  const e = guard.envelope_mm;
  const ext = (guard.wall_extensions_mm?.right_wall ?? 0) / 1000;
  const x0 = e.x_min_mm / 1000, x1 = e.x_max_mm / 1000 + ext;
  const y0 = e.y_min_mm / 1000, y1 = e.y_max_mm / 1000;
  const z1 = e.z_max_mm / 1000;
  const box = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1);
  // The glass is a tint, not a thing that shines: unlit, and one layer of it wherever one looks (its inner faces
  // only). Its floor is UNDER the table, not on it: a face lying exactly in the table's surface fought with it
  // for the front — stripes and patches over the table that came and went from frame to frame as the view moved.
  const UNDER = 0.03;
  const glass = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 + UNDER), new THREE.MeshBasicMaterial({
    color: 0x6fb7ff, transparent: true, opacity: 0.07, side: THREE.BackSide, depthWrite: false
  }));
  glass.position.set((x0 + x1) / 2, (y0 + y1) / 2, (z1 - UNDER) / 2);
  glass.userData.styleRole = 'guard-glass';
  glass.userData.itemName = `guard envelope ${Math.round((x1 - x0) * 1000)} × ${Math.round((y1 - y0) * 1000)} × ${Math.round(z1 * 1000)} mm`;
  g.add(glass);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(box),
    new THREE.LineBasicMaterial({ color: 0x5f9fe0, transparent: true, opacity: 0.8 })
  );
  edges.position.set((x0 + x1) / 2, (y0 + y1) / 2, z1 / 2);
  edges.userData.styleRole = 'guard-lines';
  g.add(edges);

  world.add(g);
  return g;
}

// ---------- FR3 ----------
const FLANGE_IN_WRIST3 = [0, 0, 0.1];
// where the arm stands when a cell is opened or reset: the robot's own start pose
// (robot.json, arm.start_deg) — over the table, tool down, clear of the tool rack
let POSE_START = [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48];
const POSE_UP = [0, -90, 0, -90, 0, 0];

const spins = [];
let flangeGroup = null;
const armCapsules = [];   // the arm links' shapes for the physics: { jointIdx, pieces } in each link's frame

async function buildArm(armCfg, meshDir) {
  const base = new THREE.Group();
  applyPose(base, armCfg.mount_table);
  world.add(base);

  const baseMesh = await loadGlb(`${meshDir}base_link.glb`);
  tagShadows(baseMesh, 'FR3 base_link');
  base.add(baseMesh);

  let parent = base;
  for (const j of CHAIN) {
    const origin = new THREE.Group();
    applyPose(origin, { xyz_m: j.xyz, rpy: j.rpy });
    parent.add(origin);
    const spin = new THREE.Group();
    origin.add(spin);
    spins.push(spin);
    const mesh = await loadGlb(`${meshDir}${j.link}.glb`);
    tagShadows(mesh, `FR3 ${j.link}`);
    spin.add(mesh);
    const cap = shapeFromObject(mesh);
    if (cap) armCapsules.push({ jointIdx: spins.length - 1, ...cap });
    parent = spin;
  }
  flangeGroup = new THREE.Group();
  flangeGroup.position.fromArray(FLANGE_IN_WRIST3);
  parent.add(flangeGroup);
  flangeGroup.add(new THREE.AxesHelper(0.05));
  return base;
}

function reflectJointsDeg(deg) {
  deg.forEach((d, i) => {
    const s = document.getElementById('j' + i);
    if (s) { s.value = d; document.getElementById('jo' + i).value = d.toFixed(1) + '°'; }
  });
}

function setJoints(deg) {
  deg.forEach((d, i) => spins[i].rotation.z = THREE.MathUtils.degToRad(d));
  reflectJointsDeg(deg);
}

function buildJointUI() {
  const host = document.getElementById('joints');
  CHAIN.forEach((j, i) => {
    const row = document.createElement('div');
    row.className = 'joint';
    const lo = THREE.MathUtils.radToDeg(j.lim[0]).toFixed(0);
    const hi = THREE.MathUtils.radToDeg(j.lim[1]).toFixed(0);
    row.innerHTML = `<label>J${i + 1}</label>
      <input type="range" id="j${i}" min="${lo}" max="${hi}" step="0.1" value="0">
      <output id="jo${i}">0.0°</output>`;
    host.appendChild(row);
    row.querySelector('input').addEventListener('input', e => {
      const v = parseFloat(e.target.value);
      spins[i].rotation.z = THREE.MathUtils.degToRad(v);
      document.getElementById('jo' + i).value = v.toFixed(1) + '°';
    });
  });
  document.getElementById('poseDemo').onclick = () => setJoints(POSE_START);
  document.getElementById('poseUp').onclick = () => setJoints(POSE_UP);
}

function addToggle(label, group, on = true) {
  group.visible = on;
  const l = document.createElement('label');
  l.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''}> ${label}`;
  l.querySelector('input').addEventListener('change', e => group.visible = e.target.checked);
  document.getElementById('toggles').appendChild(l);
}

// ---------- cell items ----------
const partNodes = new Map();   // id -> THREE.Group (parts and fixtures)

// `role`: what these are to a style that colours things by what they are — 'fixture', 'part', 'tool' (style.js)
const styleAs = (obj, role, kind = null) => obj.traverse(o => { if (o.isMesh) { o.userData.styleRole = role; if (kind) o.userData.styleKind = kind; } });
async function loadItems(list, base, parentGroup, role = null) {
  for (const it of list ?? []) {
    const holder = new THREE.Group();
    applyPose(holder, it.pose_table ?? it.pose_flange ?? { xyz_m: [0, 0, 0], rpy: [0, 0, 0] });
    holder.userData.itemName = it.name || it.id;
    if (it.mesh) {
      try {
        const m = await loadGlb(base + it.mesh);
        tagShadows(m, it.name || it.id);
        holder.add(m);
      } catch { console.warn('mesh failed:', it.mesh); }
    } else {
      const ph = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.01),
        new THREE.MeshStandardMaterial({ color: 0x3fa34d, roughness: 0.6 }));
      ph.position.z = 0.005;
      holder.add(ph);
    }
    if (it.fills) film.dressFill(holder);          // material that arrives during a run: drawn as a liquid
    if (role) styleAs(holder, role, it.item ?? it.mesh ?? it.id);
    if (it.id) partNodes.set(it.id, holder);
    parentGroup.add(holder);
  }
}

// ---------- step runner ----------
let host = null;
const agentHooks = {};          // what the agent's runs need of the scene, filled in by main()
let reloadWaiting = false;      // files changed, and the page has not reloaded yet
let running = false;
let unseen = false;             // a scene is being prepared for a step run alone: nothing of it is drawn or said
let stepNow = null;             // the step that is running
let realNow = null;             // the method it names for the real robot just now
// how material that arrives looks, and recording the page at work frame by frame (film.js)
const film = createFilm({ renderer, getHost: () => host, hooks: agentHooks, view: { camera, controls, world } });
// how the view is drawn — and, in some styles, the page round it: 'classic', 'calm', 'minimal', 'bright', … (style.js)
const styles = createStyles({ renderer, scene, camera, lights: { hemi, sun, fill }, held: () => (host?.state.held && partNodes.get(host.state.held)) || null });
window.setStyle = name => styles.set(name);
agentHooks.unseen = () => unseen;
agentHooks.stepNow = () => stepNow;
agentHooks.realNow = () => realNow;

// one line in the panel; full history in the browser console
let runLog = [];                 // the lines of the run going on (or the last one): its report carries them
function stepLog(msg) {
  console.log('[step]', msg);
  if (runLog.length < 2000) runLog.push(msg.trim());
  if (unseen) return;
  film.note(msg.trim());
  const el = document.getElementById('stepline');
  el.textContent = msg.trim();
  el.title = msg.trim();
}

// The method the running command names for the real robot (real-notes.js):
// one short phrase under the robot, for as long as that command runs — and
// at least a moment, so that a quick command's note can still be read.
let realShown = 0, realHide = null;
function showReal(note) {
  const el = document.getElementById('realNote');
  if (!el) return;
  clearTimeout(realHide);
  if (note && unseen) return;
  realNow = note ? { use: note.use, headline: realHeadline(note) } : null;
  if (note) {
    el.textContent = realHeadline(note);
    el.title = note.why ? `On the real robot: ${note.why}` : 'On the real robot';
    el.classList.add('on');
    realShown = performance.now();
  } else {
    realHide = setTimeout(() => el.classList.remove('on'), Math.max(0, 1200 - (performance.now() - realShown)));
  }
}

// A step is one file, steps/<name>.ts. It is transpiled in the page
// (types stripped by sucrase, loaded once from CDN) and imported as a blob
// module.
let sucrase = null;
async function importStep(url) {
  const src = await (await fetch(url)).text();
  sucrase ??= await import('https://cdn.jsdelivr.net/npm/sucrase@3.35.0/+esm');
  const js = sucrase.transform(src, { transforms: ['typescript'] }).code;
  const blobUrl = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
  try { return await import(blobUrl); }
  finally { URL.revokeObjectURL(blobUrl); }
}

let stepsPanel = null;
// Run steps back to back: one step from its row, or the whole loop. The
// arm starts at the first step's entry pose; every later step carries on
// from where the one before it left the arm and the parts. A failure or
// Stop ends the run there.
//
// `prepare`: steps to do FIRST, unseen — how a step from the middle of the
// loop is run alone (its ▶): the scene is reset, the loop's earlier steps
// are done at once with nothing drawn and nothing said, and then the step
// itself runs as usual, from the scene it expects. A preparing step that
// fails ends the run there, and says which one it was.
// Resolves with what came of it: { ok, error?, step?, prepared? } (the agent's runs report it).
async function runSteps(appId, list, mountToolFn, what = 'step', { prepare = [] } = {}) {
  if (running) { stepLog('already running'); return { ok: false, error: 'a run is already in progress in the viewer' }; }
  if (!list.length) { status(`${what}: nothing to run`); return { ok: false, error: 'nothing to run' }; }
  running = true;
  runLog = [];
  if (prepare.length) agentHooks.resetScene();
  host.reset();
  [...prepare, ...list].forEach(s => stepsPanel?.setState(s.id, 'idle'));
  const prepared = prepare.map(s => s.id);
  let now = null, preparing = false, first = true;
  // Steps run back to back are ONE motion: a step starts where the last one
  // ended. The first step of a run sets the scene (its tool on the arm, the
  // arm at its entry). Every later one starts from wherever the arm is —
  // its first move is planned from there — and should find the tool it
  // works with already on the arm; where it does not, the tool is put on
  // and the run says so (`joins`).
  const joins = [];
  const runOne = async s => {
    const mod = await importStep(`/applications/${appId}/steps/${s.id}.ts?v=${Date.now()}`);
    const entry = mod.entry?.joints_deg;
    if (first) {
      if (s.tool) await mountToolFn(s.tool);
      if (entry) host.snapJointsDeg(entry);
    } else {
      const j = joinOf(host.toolId(), s);
      if (j) { joins.push({ step: s.id, ...j }); stepLog(`  ⚠ ${joinLine(s.id, j)}`); await mountToolFn(s.tool); }
    }
    first = false;
    await mod.default(host.api, host.ctx);
  };
  try {
    if (prepare.length) {
      // unseen and at once: every motion ends on the next turn of the host's clock, which is turned here
      // (not once a frame), and neither the picture nor the lines under it follow
      preparing = true;
      unseen = true;
      host.setSpeed(1e6);
      const clock = setInterval(() => host.update(0.05), 0);
      try {
        for (const [i, s] of prepare.entries()) {
          now = s.id;
          status(`preparing the scene for ${list[0].id}: ${s.id} (${i + 1}/${prepare.length})…`);
          stepLog(`▷ preparing: ${s.id}`);
          await runOne(s);
          stepsPanel?.setState(s.id, 'done');
        }
        if (host.state.aborted) throw new Error('aborted');       // Stop, pressed between two commands
      } finally {
        clearInterval(clock);
        host.setSpeed(parseFloat(document.getElementById('speedSel').value) || 1);
        unseen = false;
      }
      preparing = false;
      host.reset();                                               // the step's own run: its notes, not the preparation's
      runLog = prepared.map(id => `prepared: ${id}`);
    }
    for (const [i, s] of list.entries()) {
      now = s.id; stepNow = s.id;
      stepsPanel?.setState(s.id, 'running');
      status(list.length > 1 ? `running ${what}: ${s.id} (${i + 1}/${list.length})…` : `running ${s.id}…`);
      stepLog(`▶ ${s.id}`);
      await runOne(s);
      stepLog(`✓ ${s.id}`);
      stepsPanel?.setState(s.id, 'done');
    }
    status(`${what} done`);
    return { ok: true, prepared, joins };
  } catch (e) {
    const stopped = e.message === 'aborted';
    // a failure while preparing is the EARLIER step's: say so, and which step was to run
    const where = preparing ? `while preparing the scene for ${list[0].id}, ${now} failed: ` : '';
    if (stopped) { status(preparing ? `${what} stopped while its scene was being prepared` : `${what} stopped`); stepLog('■ stopped'); }
    else { status(`${what} failed: ${where}${e.message}`); stepLog('✗ ' + where + e.message); console.error(e); }
    if (now) stepsPanel?.setState(now, stopped ? 'stopped' : 'failed');
    const out = { ok: false, step: now, error: stopped ? 'stopped by the user' : where + e.message, prepared, joins, ...(preparing ? { preparing: true } : {}) };
    // a failure is kept with the application — what was run, the log, where everything is, pictures —
    // so that whoever is asked about it later (the agent) can open what the user saw
    if (!stopped) agentHooks.recordFailure?.({ ...out, ran: list.map(s => s.id) });
    return out;
  } finally {
    running = false;
  }
}

// The applications: a list to open one, and a button that makes a new one.
// Opening is a page load with ?app=<id>.
function buildAppUI(apps, current) {
  // (an artifact's address takes no ?app=: there the choice is remembered and the page reloaded)
  const open = id => {
    localStorage.setItem('app.last', id);
    if (pageHost) location.reload(); else location.search = `?app=${encodeURIComponent(id)}`;
  };
  localStorage.setItem('app.last', current);
  const sel = document.getElementById('appSel');
  sel.innerHTML = '';
  for (const a of apps.some(x => x.id === current) ? apps : [{ id: current, name: current }, ...apps]) {
    const o = document.createElement('option');
    o.value = a.id; o.textContent = a.name && a.name !== a.id ? `${a.name}  (${a.id})` : a.id;
    sel.appendChild(o);
  }
  sel.value = current;
  sel.addEventListener('change', () => open(sel.value));
  // The page beside a chat changes nothing that is kept: New and Import stay in sight, switched off,
  // and say where the thing is asked for when they are pointed at.
  const askInChat = (id, note) => {
    const b = document.getElementById(id);
    b.classList.add('off');
    b.setAttribute('aria-disabled', 'true');
    b.removeAttribute('title');
    b.dataset.note = note;
    b.onclick = () => status(note);
  };
  if (pageHost?.fixed) {
    askInChat('appNew', 'To make a new application, ask Claude in the chat');
    askInChat('appImport', 'To open an application file, attach it in the chat and ask Claude to add it');
  } else document.getElementById('appNew').onclick = async () => {
    const name = await ask('Name of the new application', { placeholder: 'for example: button assembly', ok: 'Create' });
    if (!name?.trim()) return;
    const r = await (await fetch('/__applications/new', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Microfactory': 'chat' },
      body: JSON.stringify({ name: name.trim(), like: current }),
    })).json();
    if (r.error) { status('new application: ' + r.error); tell(r.error); return; }
    open(r.id);
  };

  // One file to keep or to send: <name>.microfactory, the whole folder.
  const HEAD = { 'X-Microfactory': 'chat' };
  document.getElementById('appExport').onclick = async () => {
    status(`exporting ${current}…`);
    const r = await fetch(`/__applications/export?app=${encodeURIComponent(current)}`, { headers: HEAD });
    if (!r.ok) { const e = (await r.json().catch(() => ({}))).error ?? r.status; status('export failed: ' + e); tell('Export failed: ' + e); return; }
    const blob = await r.blob();
    // the server names the file: <application>-<date>-<time>.microfactory,
    // when it was saved, to the second
    const fileName = r.headers.get('X-Microfactory-File') ?? `${current}.microfactory`;
    if (pageHost) {
      // an artifact page saves through its host (it may not start a download itself)
      try {
        const path = await pageHost.saveFile(fileName, blob);
        status(`exported ${path} (${(blob.size / 1e6).toFixed(1)} MB)`);
        tell(`Exported “${current}” as one file:\n${path}`);
      }
      catch (e) { status('export failed: ' + e.message); tell('Export failed: ' + e.message); }
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    status(`exported ${fileName} (${(blob.size / 1e6).toFixed(1)} MB)`);
    // the status line is soon overwritten and a browser may save without showing anything: say it
    tell(`Exported “${current}” as one file (${(blob.size / 1e6).toFixed(1)} MB):\n${fileName}\n\nThe browser saved it with its downloads — usually the Downloads folder.`);
  };
  const pick = document.getElementById('appPick');
  if (!pageHost?.fixed) document.getElementById('appImport').onclick = () => pick.click();
  // (the shareable edition can only save its export as <name>.microfactory.zip: the application's name is read
  // without that ending, also by a server that knows only .microfactory)
  const send = (file, existing) => fetch(
    `/__applications/import?name=${encodeURIComponent(file.name.replace(/(\.microfactory)( \(\d+\))?\.zip$/i, '$1'))}&existing=${existing}`,
    { method: 'POST', headers: { ...HEAD, 'Content-Type': 'application/octet-stream' }, body: file }).then(r => r.json());
  async function importFile(file) {
    status(`importing ${file.name}…`);
    let r = await send(file, 'ask');
    if (r.exists && r.identical) {
      status(`${file.name} is exactly what is here already — nothing to import`);
      if (r.id !== current) open(r.id);
      return;
    }
    if (r.exists) {
      // never overwrite silently: replace (the one here is kept as a backup) or keep both
      const what = r.same ? `"${r.name}" is already here (an earlier or later version of this same application).`
        : `Another application is already here under the name "${r.id}".`;
      const how = await choose(`${what}\n\n${pageOnly ? 'Replacing takes the one here out of the list — export it first if you may want it back.' : 'Replacing moves the one here to .backups/ — it is not deleted.'}`, [
        { label: 'Cancel', value: null },
        { label: 'Import as a separate copy', value: 'copy' },
        { label: 'Replace it', value: 'replace', primary: true },
      ]);
      if (!how) { status('import cancelled'); return; }
      r = await send(file, how);
    }
    if (r.error) { status('import failed: ' + r.error); tell('Import failed: ' + r.error); return; }
    open(r.id);
  }
  pick.addEventListener('change', () => { const f = pick.files[0]; pick.value = ''; if (f) importFile(f); });
  window.importApplication = importFile;    // console access, and for tests

  // The shareable edition keeps the user's changes over the application it
  // came with, and has no folder to mend a broken file in: this is the way back.
  if (pageOnly && pageHost.original?.(current)) {
    const reset = document.createElement('button');
    reset.id = 'appReset';
    reset.textContent = 'Reset to original';
    reset.title = 'put this application back as it came with the page: your changes to its files are dropped';
    reset.onclick = async () => {
      const go = await choose(`Put “${current}” back as it came with the page?\n\nEvery change made to its files here is dropped — the layout, the steps, the loop. Export first if you may want the changes back.`, [
        { label: 'Cancel', value: null },
        { label: 'Reset to original', value: true, primary: true },
      ]);
      if (!go) return;
      status(`resetting ${current}…`);
      try { await pageHost.resetApplication(current); }
      catch (e) { status('reset failed: ' + e.message); tell('Reset failed: ' + e.message); }
    };
    reset.style.cssText = 'display:block;width:100%;margin:0 0 8px';     // a row of its own under Export and Import
    document.getElementById('appFile').after(reset);
  }
}

async function buildStepUI(cell, mountToolFn) {
  const app = encodeURIComponent(cell.application);
  let steps = [];
  let selecting = Promise.resolve();      // the tool of the row selected last, being put on the arm
  const loop = cell.loop;
  try {
    steps = await (await fetch(`/__steps?app=${app}`)).json();
  } catch { /* not serve.py */ }

  stepsPanel = createStepsPanel({
    el: document.getElementById('steps'), steps, loop,
    fixed: !!pageHost?.fixed,                          // the page beside a chat: the loop is changed there
    onSelect: s => { selecting = (async () => { if (s.tool && !running) await mountToolFn(s.tool); })().catch(e => console.warn(e)); },
    // ▶ on a row. A step further down the loop runs alone from a PREPARED scene: reset, and the loop's
    // earlier steps done first, unseen (runSteps). Shift-click: from the scene as it stands, as it is.
    onRun: async (s, { asIs = false } = {}) => {
      await selecting;          // (the row was selected by the same click: its tool is on the arm before another is asked for)
      return runSteps(cell.application, [s], mountToolFn, 'step', { prepare: asIs ? [] : stepsPanel.stepsBefore(s.id) });
    },
    // a drag changed the loop: its order goes into the application's manifest
    onSave: async ids => {
      const r = await (await fetch('/__loop/save', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Microfactory': 'chat' },
        body: JSON.stringify({ app: cell.application, steps: ids }),
      })).json();
      if (r.error) { status('step order not saved: ' + r.error); throw new Error(r.error); }
      status('loop order saved');
    },
  });
  // the whole loop, in the order the list shows it
  document.getElementById('btnLoop').onclick = () => runSteps(cell.application, stepsPanel.loopSteps(), mountToolFn, 'loop');
  window.stepsPanel = stepsPanel;   // console access: stepsPanel.select('pick-place-case')

  document.getElementById('btnPause').onclick = () => {
    if (host.state.paused) { host.resume(); document.getElementById('btnPause').textContent = 'Pause'; }
    else { host.pause(); document.getElementById('btnPause').textContent = 'Resume'; }
  };
  document.getElementById('btnNext').onclick = () => { host.step(); document.getElementById('btnPause').textContent = 'Pause'; };
  document.getElementById('btnStop').onclick = () => host.abort();
  document.getElementById('speedSel').addEventListener('change', e => host.setSpeed(parseFloat(e.target.value)));
}

// ---------- load the cell ----------
async function main() {
  // which application, on which robot: ?app=<name> (default: the first
  // one) and, to try it on another robot, ?robot=<name>
  const query = new URLSearchParams(location.search);
  let apps = [];
  try { apps = await (await fetch('/__applications')).json(); } catch { /* not serve.py */ }
  // ?app= says which; otherwise the one opened last, otherwise the first
  const last = localStorage.getItem('app.last');
  const appId = query.get('app') ?? (apps.some(a => a.id === last) ? last : apps[0]?.id) ?? 'demo-application';
  buildAppUI(apps, appId);
  let cell;
  try {
    cell = await loadCell(async p => {
      const r = await fetch('../' + p);
      if (!r.ok) throw new Error(`${p}: not found`);
      return r.json();
    }, appId, query.get('robot'));
  } catch (e) {
    status('cannot load the cell: ' + e.message);
    throw e;
  }
  document.getElementById('cellName').textContent = cell.name;
  document.documentElement.dataset.application = cell.application;
  document.title = cell.name;

  buildTable(cell.table);
  const guard = buildGuard(cell.guard);
  if (cell.arm.start_deg?.length === 6) POSE_START = cell.arm.start_deg;
  await buildArm(cell.arm, `../${cell.robot_dir}arm/meshes/`);
  buildJointUI();
  setJoints(POSE_START);

  const fixtures = new THREE.Group(); world.add(fixtures);
  const parts = new THREE.Group(); world.add(parts);
  status('loading fixtures…');
  await loadItems(cell.fixtures, '../', fixtures, 'fixture');
  status('loading parts…');
  await loadItems(cell.parts, '../', parts, 'part');

  const stack = new THREE.Group(); flangeGroup.add(stack);
  status('loading flange stack…');
  await loadItems(cell.flange_stack, '../', stack);

  const toolHolder = new THREE.Group(); flangeGroup.add(toolHolder);
  const sel = document.getElementById('toolSel');
  const toolCache = {};
  for (const t of cell.tools) {
    const o = document.createElement('option');
    o.value = t.id; o.textContent = t.name;
    sel.appendChild(o);
  }
  // the tools resting in the rack: every stand's tool except the one on
  // the arm, at the stand's measured docked pose
  const rack = new THREE.Group(); world.add(rack);
  async function showRack(mountedId) {
    rack.clear();
    await loadItems(dockedTools(cell, mountedId).map(({ id, ...rest }) => rest), '../', rack, 'tool');
  }
  let mountedId = null;
  async function mountTool(id) {
    toolHolder.clear();
    sel.value = id;
    mountedId = id;
    await showRack(id);
    const t = cell.tools.find(x => x.id === id);
    if (!t || !t.mesh) return;
    if (!toolCache[id]) toolCache[id] = await loadGlb('../' + t.mesh);
    const m = toolCache[id].clone();
    tagShadows(m, t.name);
    styleAs(m, 'tool');
    toolHolder.add(m);
    fingersOf(t, m);
  }
  // A gripper's FINGERS open and close with its output. The tool is drawn holding (gripper.json, `grip`); its
  // `fingers` say which of its parts move: those beyond `beyond_z_m` along the tool, to either side of the
  // middle along `axis_flange` — each goes `opens_each_m` outward when the output is off. Only the picture
  // moves (what is held, and what the tool can touch, are the physics', and do not depend on this).
  let fingers = null;
  function fingersOf(t, m) {
    fingers = null;
    const f = t.grip?.fingers;
    if (!f || !t.grip.opens_each_m) return;
    const axis = new THREE.Vector3(...(f.axis_flange ?? [1, 0, 0])).normalize(), parts = [];
    m.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(toolHolder.matrixWorld).invert(), box = new THREE.Box3(), c = new THREE.Vector3();
    m.traverse(o => {
      if (!o.isMesh) return;
      box.setFromObject(o).applyMatrix4(inv);                       // in the flange frame
      if (box.min.z < (f.beyond_z_m ?? 0) - 1e-4) return;
      const side = Math.sign(box.getCenter(c).dot(axis));
      if (side) parts.push({ o, side, home: o.position.clone() });
    });
    // (a part's own frame is the flange frame here: tools are modelled in it)
    if (parts.length) fingers = { parts, axis, open: t.grip.opens_each_m, output: t.grip.output, at: 1 };
  }
  agentHooks.moveFingers = dt => {
    if (!fingers || !host) return;
    const want = host.state.io?.[fingers.output] ? 0 : 1;           // 1 open, 0 closed on the part
    fingers.at += Math.sign(want - fingers.at) * Math.min(Math.abs(want - fingers.at), dt / 0.18);
    for (const p of fingers.parts) p.o.position.copy(p.home).addScaledVector(fingers.axis, p.side * fingers.open * fingers.at);
  };
  status('loading tool…');
  await mountTool(cell.mounted_tool);
  // the cell's envelope: the physics has its ceiling as a slab over the cell
  const cellGuard = (() => {
    const e = cell.guard.envelope_mm;
    const ext = (cell.guard.wall_extensions_mm?.right_wall ?? 0) / 1000;
    return { x0: e.x_min_mm / 1000, x1: e.x_max_mm / 1000 + ext, y0: e.y_min_mm / 1000, y1: e.y_max_mm / 1000, z1: e.z_max_mm / 1000 };
  })();

  // A tool's HOSE or cable to something that stands in the cell (a
  // dispenser's air line to its syringe) is NOT drawn or simulated: how it
  // runs is settled on the real robot, at setup. What is shown is a SIGN
  // that there will be one — a short stub of it at each end, at the port on
  // the machine and at the port on the tool — and pointing at a stub says
  // so. The gripper says where: `hose: { name, fixture, port_fixture_m,
  // dir_fixture, port_flange_m, dir_flange, radius_m, color }`.
  // The sign is SCHEMATIC, the way a drawing shows a line that goes on: a
  // few short dashes leaving the port, each fainter than the last — not a
  // solid piece, which would read as a part of the machine (an antenna).
  const HOSE_DASHES = [1, 0.7, 0.45, 0.25, 0.12], HOSE_DASH = 0.009, HOSE_GAP = 0.006;
  const hoseStubs = [];
  function drawHose() {
    const t = cell.tools.find(x => x.id === mountedId), h = t?.hose;
    const key = h ? mountedId : '';
    if (drawHose.key === key) return;
    drawHose.key = key;
    while (hoseStubs.length) { const m = hoseStubs.pop(); m.parent?.remove(m); m.geometry.dispose(); m.material.dispose(); }
    const fx = h && partNodes.get(h.fixture);
    if (!h) return;
    const color = new THREE.Color(...(h.color ?? [0.12, 0.42, 0.86]));
    const stub = (parent, at, dirv) => {
      const r = (h.radius_m ?? 0.003) * 0.7, d = new THREE.Vector3(...dirv).normalize();
      HOSE_DASHES.forEach((opacity, i) => {
        const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, HOSE_DASH, 10),
          new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: opacity > 0.5 }));
        m.position.fromArray(at).addScaledVector(d, HOSE_GAP + i * (HOSE_DASH + HOSE_GAP) + HOSE_DASH / 2);
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
        m.userData.itemName = `${h.name ?? 'hose'} — connects here; routed at setup on the real robot`;
        parent.add(m);
        hoseStubs.push(m);
      });
    };
    stub(flangeGroup, h.port_flange_m, h.dir_flange ?? [0, 0, -1]);
    if (fx) stub(fx, h.port_fixture_m, h.dir_fixture ?? [0, 0, 1]);
  }
  agentHooks.drawHose = drawHose;

  // What hangs on the flange with a tool mounted, as shapes for the physics:
  // the flange stack and the tool. Worked out once
  // per tool — the physics holds every tool it has been given, and a tool
  // change only switches which one counts.
  const flangeShapes = new Map();
  let stackShapes = null;
  async function shapesOnFlange(id) {
    if (flangeShapes.has(id)) return flangeShapes.get(id);
    stackShapes ??= stack.children.map(c => shapeFromObject(c)).filter(Boolean);
    const shapes = [...stackShapes];
    const t = cell.tools.find(x => x.id === id);
    // the tool as the convex pieces it brings (gripper.json, `collision_pieces`), else as the pieces of its mesh
    if (t?.collision_pieces) shapes.push({ pieces: (await (await fetch('../' + t.collision_pieces)).json()).pieces });
    else if (t?.mesh) {
      if (!toolCache[id]) toolCache[id] = await loadGlb('../' + t.mesh);
      shapes.push(shapeFromObject(toolCache[id]));
    }
    flangeShapes.set(id, shapes.filter(Boolean));
    return flangeShapes.get(id);
  }
  const mountToolTracked = async id => {
    if (id === mountedId) return;
    await mountTool(id);
    try { await mjWorldRef?.setTool(await shapesOnFlange(id)); } catch (e) { console.warn('[mj] tool change failed', e); }
  };
  // picking a tool by hand goes the same way, so the physics always has
  // the tool that is drawn
  sel.addEventListener('change', e => mountToolTracked(e.target.value));


  // red marker where a predicted collision was reported
  const hitMarker = new THREE.Mesh(
    new THREE.SphereGeometry(0.012, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xff3030 }));
  hitMarker.visible = false;
  world.add(hitMarker);
  // the tool's tip, where three.js has it
  agentHooks.tipWorld = () => {
    const t = cell.tools.find(x => x.id === mountedId);
    return t?.tip_flange_m && flangeGroup ? flangeGroup.localToWorld(new THREE.Vector3(...t.tip_flange_m)) : null;
  };

  addToggle('guard box', guard);
  addToggle('fixtures', fixtures);
  addToggle('parts', parts);
  addToggle('flange stack', stack);
  addToggle('tools in the rack', rack);

  // MuJoCo is THE geometry backend (collision, touch, physics,
  // measurements). It is required: without `npm install` steps cannot
  // run, though the scene itself still renders for inspection.
  let mjWorldRef = null;
  window.mjWorld = () => mjWorldRef;   // console/debug access
  const backendBadge = document.createElement('div');
  backendBadge.style.cssText = 'margin-top:6px;color:#7d8a99;font-size:11px';
  backendBadge.textContent = 'physics: loading MuJoCo…';
  document.getElementById('toggles').appendChild(backendBadge);
  try {
    status('loading physics…');
    // In a browser MuJoCo comes from the folder's node_modules. An artifact
    // page can import code only from its own files or the CDN, so there the
    // module comes from the CDN — at exactly the version the page carries —
    // and the compiled physics (the .wasm) from the page's pack, as bytes.
    const MJ = '/node_modules/@mujoco/mujoco/';
    let mjModule = MJ + 'mujoco.js', mjOptions = {};
    if (pageHost) {
      const pkg = await fetch(MJ + 'package.json').then(r => (r.ok ? r.json() : Promise.reject(new Error(pageOnly ? 'this page does not carry MuJoCo' : 'MuJoCo is not installed in the workspace: run `npm install` there'))));
      if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error(`unexpected MuJoCo version ${pkg.version}`);
      mjModule = `https://cdn.jsdelivr.net/npm/@mujoco/mujoco@${pkg.version}/mujoco.js`;
      mjOptions = { wasmBinary: await fetch(MJ + 'mujoco.wasm').then(r => r.arrayBuffer()) };
    }
    const loadMujoco = (await import(mjModule)).default;
    const mjmod = await loadMujoco(mjOptions);
    // every tool the steps work with is in the physics from the start: changing between them builds nothing
    let stepTools = [];
    try { stepTools = (await (await fetch(`/__steps?app=${encodeURIComponent(cell.application)}`)).json()).map(x => x.tool); } catch { /* none listed */ }
    const toolShapes = new Map();
    for (const id of new Set([sel.value, cell.changer?.bare_tool_id, ...stepTools].filter(id => cell.tools.some(t => t.id === id)))) toolShapes.set(id, await shapesOnFlange(id));
    mjWorldRef = await createMjWorld({
      getToolId: () => sel.value,
      mj: mjmod, cellData: cell, armCapsules, toolShapes, guardBox: cellGuard,
      loadStlBuffer: p => fetch('../' + p).then(r => {
        if (!r.ok) throw new Error(`${p}: ${r.status}`);
        return r.arrayBuffer();
      }),
    });
    backendBadge.textContent = 'physics: MuJoCo';
    backendBadge.style.color = '#7fd0a0';
  } catch (e) {
    console.warn('[mj] backend failed to load:', e);
    // (the shareable edition has no terminal to run anything in: there it is the page or the network that failed)
    backendBadge.textContent = pageOnly ? 'physics: UNAVAILABLE — reload the page to try again' : 'physics: UNAVAILABLE — run `npm install`, then reload';
    backendBadge.title = pageOnly ? String(e?.message ?? e) : '';
    backendBadge.style.color = '#ff7f7f';
    stepLog(pageOnly ? 'MuJoCo failed to load — steps disabled (reload the page to try again)' : 'MuJoCo failed to load — steps disabled (run `npm install`)');
    document.getElementById('steps').classList.add('disabled');
  }

  // (a cell may run its simulation without the joints' range limits: robot.json, arm.simulate_joint_limits)
  IK.setJointLimits(cell.arm.simulate_joint_limits !== false);
  // the step host
  host = createHost({
    cellData: cell,
    spins, flangeGroup, worldGroup: world, partNodes,
    mountMat: IK.fromXyzRpy(cell.arm.mount_table.xyz_m, cell.arm.mount_table.rpy),
    getToolId: () => sel.value,
    mountTool: id => mountToolTracked(id),        // a step changing tools at a stand (putTool / takeTool)
    onLog: stepLog,
    onReal: showReal,
    onJoints: reflectJointsDeg,
    getMjWorld: () => mjWorldRef,
    onCollision: (point) => { hitMarker.position.fromArray(point); hitMarker.visible = true; },
  });
  window.host = host;  // console access for debugging steps

  const colToggle = document.createElement('label');
  colToggle.innerHTML = `<input type="checkbox" checked> collision check`;
  colToggle.querySelector('input').addEventListener('change', e => host.setCollisionCheck(e.target.checked));
  document.getElementById('toggles').appendChild(colToggle);


  // debug view: the MOVING side of every collision decision — the shapes
  // the physics has for each arm link and for the flange stack + tool (each
  // piece drawn as the convex hull the engine makes of it). They attach to
  // the joint frames, so they ride along with the arm.
  const capMeshes = [];
  const capToggle = document.createElement('label');
  capToggle.innerHTML = `<input type="checkbox"> collision shapes (arm, tool)`;
  capToggle.querySelector('input').addEventListener('change', async e => {
    while (capMeshes.length) { const m = capMeshes.pop(); m.parent?.remove(m); }
    if (!e.target.checked) return;
    const { ConvexGeometry } = await import('three/addons/geometries/ConvexGeometry.js');
    const mat = new THREE.MeshBasicMaterial({ color: 0x4da3ff, transparent: true, opacity: 0.3, depthWrite: false });
    const add = (parentObj, shape, name) => {
      for (const pts of shape.pieces ?? []) {
        const mesh = new THREE.Mesh(new ConvexGeometry(pts.map(p => new THREE.Vector3(...p))), mat);
        mesh.userData.itemName = `collision shape: ${name}`;
        parentObj.add(mesh);
        capMeshes.push(mesh);
      }
    };
    armCapsules.forEach(c => add(spins[c.jointIdx], c, `link J${c.jointIdx + 1}`));
    (await shapesOnFlange(mountedId)).forEach((c, i) => add(flangeGroup, c, `tool/stack ${i}`));
  });
  document.getElementById('toggles').appendChild(capToggle);

  // debug view: the EXACT backend's obstacle geometry — the box
  // decomposition each item collides as in MuJoCo. Boxes are children of
  // the item nodes, so they follow moved and held parts live.
  const mjBoxGroups = [];
  const mjBoxToggle = document.createElement('label');
  mjBoxToggle.innerHTML = `<input type="checkbox"> MuJoCo boxes`;
  mjBoxToggle.querySelector('input').addEventListener('change', e => {
    while (mjBoxGroups.length) { const g = mjBoxGroups.pop(); g.parent?.remove(g); }
    if (!e.target.checked) return;
    const w = mjWorldRef;
    if (!w) { stepLog('MuJoCo backend not active'); e.target.checked = false; return; }
    const mat = new THREE.MeshBasicMaterial({
      color: 0x51e8c8, transparent: true, opacity: 0.22, depthWrite: false,
    });
    for (const [id, boxes] of w.getBoxes()) {
      const node = partNodes.get(id);
      if (!node) continue;
      const g = new THREE.Group();
      g.userData.itemName = `MuJoCo boxes: ${id}`;
      const edgeMat = new THREE.LineBasicMaterial({ color: 0x19c9a6 });
      for (const b of boxes) {
        const geo = new THREE.BoxGeometry(...b.size);
        const m = new THREE.Mesh(geo, mat);
        m.position.set(...b.center);
        g.add(m);
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat);
        e.position.copy(m.position);
        g.add(e);
      }
      node.add(g);
      mjBoxGroups.push(g);
    }
  });
  document.getElementById('toggles').appendChild(mjBoxToggle);

  // CONTACT FORCES: static equilibrium under gravity at the current
  // poses — an arrow per contact (direction = push on the second body,
  // length/colour = magnitude). Refreshes twice a second while enabled.
  let forceGroup = null, forceTimer = null;
  const d2rApp = d => d * Math.PI / 180;
  function liveMat(node) {
    node.updateWorldMatrix(true, false);
    world.updateWorldMatrix(true, false);
    const m = world.matrixWorld.clone().invert().multiply(node.matrixWorld);
    const e = m.elements;
    return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14], 0, 0, 0, 1];
  }
  function refreshForces() {
    const w2 = mjWorldRef;
    if (!w2) return;
    if (forceGroup) { world.remove(forceGroup); forceGroup = null; }
    try {
      w2.setArm(host.api.joints().map(d2rApp));
      for (const it of cell.parts ?? []) {
        const node = partNodes.get(it.id);
        if (node) w2.setPartPose(it.id, liveMat(node));
      }
      const fs = w2.contactForces().filter(f => f.fn > 0.01);
      forceGroup = new THREE.Group();
      for (const f of fs) {
        const mag = Math.sqrt(f.fn);                      // visual scale
        const len = Math.min(0.12, 0.02 + 0.04 * mag);
        const color = f.fn < 0.3 ? 0x7fd0a0 : f.fn < 1.5 ? 0xffc94d : 0xff5f5f;
        const dir = new THREE.Vector3(...f.normal).normalize();
        const arrow = new THREE.ArrowHelper(dir, new THREE.Vector3(...f.pos), len, color, len * 0.35, len * 0.2);
        arrow.traverse(o => { o.userData.itemName = `${f.fn.toFixed(2)} N · ${f.a} ↔ ${f.b}`; });
        forceGroup.add(arrow);
      }
      world.add(forceGroup);
    } catch (e) { console.warn('[forces]', e); }
  }
  const forceToggle = document.createElement('label');
  forceToggle.innerHTML = `<input type="checkbox"> contact forces`;
  forceToggle.querySelector('input').addEventListener('change', e => {
    if (forceTimer) { clearInterval(forceTimer); forceTimer = null; }
    if (forceGroup) { world.remove(forceGroup); forceGroup = null; }
    if (!e.target.checked) return;
    if (!mjWorldRef) { stepLog('physics backend not active'); e.target.checked = false; return; }
    refreshForces();
    forceTimer = setInterval(refreshForces, 500);
  });
  document.getElementById('toggles').appendChild(forceToggle);

  // reset the SCENE in place (camera stays): parts back to their loaded
  // poses — including one riding the flange — collision world restored,
  // run state cleared, arm to the dock pose
  const resetScene = () => {
    host.abort();
    host.reset();
    host.state.held = null;
    host.state.io = {};
    for (const it of cell.parts ?? []) {
      const node = partNodes.get(it.id);
      if (!node || it.fills) continue;        // what was filled in is put back by the host, below
      world.attach(node);
      applyPose(node, it.pose_table);
      node.updateMatrix();
    }
    host.resetFills();
    setJoints(POSE_START);
    stepLog('scene reset');
    status('scene reset');
  };
  document.getElementById('btnReset').onclick = resetScene;
  agentHooks.resetScene = resetScene;
  agentHooks.partNow = id => {
    const node = partNodes.get(id);
    if (!node) return null;
    node.updateWorldMatrix(true, false);
    const p = world.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
    return [p.x, p.y, p.z];
  };
  agentHooks.state = () => ({
    held: host.state.held ?? null,
    io: { ...(host.state.io ?? {}) },
    tool: sel.value,
    joints_deg: spins.map(sp => Math.round(THREE.MathUtils.radToDeg(sp.rotation.z) * 100) / 100),
  });

  // ---------- interactive part pushing ----------
  // click a part to select it, then push it with the keyboard. Each
  // press is a REAL physics push (a capped force through MuJoCo): the
  // part slides and stops against walls — it can never teleport or
  // tunnel.
  //   arrows      push horizontally, relative to the camera (8 N)
  //   Z (or PgDn) press down firmly (30 N — seats a jammed part)
  //   X (or PgUp) lift gently (8 N)
  //   Shift       fine steps (0.1 mm instead of 1 mm)
  //   Esc         deselect
  // (letters chosen to leave WASD free for future bindings)
  {
    const nodeToPart = new Map();
    for (const it of cell.parts ?? []) {
      const n = partNodes.get(it.id);
      if (n) nodeToPart.set(n, it.id);
    }
    let selected = null, outline = null;
    const select = id => {
      if (outline) { scene.remove(outline); outline = null; }
      selected = id;
      setFlyFocus(id ? partNodes.get(id) : null);   // F frames it
      if (id) {
        // BoxHelper builds scene-space geometry, so it must live on the
        // scene root, not inside the rotated table-frame group
        outline = new THREE.BoxHelper(partNodes.get(id), 0xffc94d);
        scene.add(outline);
        stepLog(`${id} selected — arrows push · Z press in · X lift · F frame · Esc done`);
      }
    };
    window.selectPart = select;              // console/debug access
    const pickRay = new THREE.Raycaster();
    let downAt = null;
    renderer.domElement.addEventListener('pointerdown', ev => { downAt = [ev.clientX, ev.clientY]; });
    renderer.domElement.addEventListener('pointerup', ev => {
      if (!downAt || Math.hypot(ev.clientX - downAt[0], ev.clientY - downAt[1]) > 5) return;  // orbit drag
      pickRay.setFromCamera(viewPoint(ev), camera);
      const hits = pickRay.intersectObjects(world.children, true).filter(h =>
        h.object.visible && h.object.isMesh &&
        !(h.object.material?.transparent && h.object.material.opacity < 0.5));
      for (const h of hits) {
        let o = h.object;
        while (o && !nodeToPart.has(o)) o = o.parent;
        if (o) { select(nodeToPart.get(o)); return; }
      }
      if (selected) { select(null); stepLog('push mode off'); }
    });
    addEventListener('keydown', ev => {
      if (!selected) return;
      const key = shortcutKey(ev);     // null while typing in a field
      if (key === null) return;
      if (key === 'Escape') { select(null); stepLog('push mode off'); return; }
      if (running || host?.state.busy) return;
      if (host?.state.held === selected) { stepLog(`${selected} is held by the arm`); return; }
      let dir = null, force = 8;
      if (key === 'z' || key === 'PageDown') { dir = [0, 0, -1]; force = 30; }
      else if (key === 'x' || key === 'PageUp') dir = [0, 0, 1];
      else if (ev.key.startsWith('Arrow')) {
        // camera-relative horizontal directions, in the table frame
        const fwd = new THREE.Vector3();
        camera.getWorldDirection(fwd);
        const inv = new THREE.Matrix4().extractRotation(world.matrixWorld).invert();
        fwd.applyMatrix4(inv); fwd.z = 0;
        if (fwd.lengthSq() < 1e-6) return;
        fwd.normalize();
        const right = new THREE.Vector3(fwd.y, -fwd.x, 0);
        const d = { ArrowUp: fwd, ArrowDown: fwd.clone().negate(),
                    ArrowRight: right, ArrowLeft: right.clone().negate() }[ev.key];
        if (!d) return;
        dir = [d.x, d.y, d.z];
      } else return;
      ev.preventDefault();
      const w2 = mjWorldRef;
      if (!w2) { stepLog('physics backend not active'); return; }
      const step = ev.shiftKey ? 0.0001 : 0.001;
      // push in the CURRENT world: live scene poses and arm
      w2.setArm(host.api.joints().map(v => v * Math.PI / 180));
      for (const it of cell.parts ?? []) {
        const n = partNodes.get(it.id);
        if (n) w2.setPartPose(it.id, liveMat(n));
      }
      const res = w2.pushPart(selected, dir, step, { force });
      if (!res) return;
      const m = res.pose;
      const m4 = new THREE.Matrix4().set(
        m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);
      const node = partNodes.get(selected);
      node.position.setFromMatrixPosition(m4);
      node.quaternion.setFromRotationMatrix(m4);
      node.updateMatrix();
      outline?.update();
      const blocked = res.moved < step - 1e-6;
      stepLog(`${selected}: pushed ${(res.moved * 1000).toFixed(2)} mm${blocked ? ' — blocked' : ''}`);
    });
  }

  await buildStepUI(cell, mountToolTracked);

  // ---------- what a run reports: the log, the parts that moved, the arm, and pictures ----------
  // The pictures are taken with cameras of their own (the user's view is not touched): the whole
  // cell, and a close-up of what the run was about — the parts that moved and the tool.
  const look = (box, dirTable) => {
    const cam = camera.clone();
    cam.clearViewOffset();                                 // (a style may lift the page's view over its card: these pictures have no card)
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 0.04);
    const half = Math.min(THREE.MathUtils.degToRad(cam.fov / 2), Math.atan(Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.aspect));
    const dist = r / Math.sin(half) * 1.1;
    const d = new THREE.Vector3(...dirTable).normalize().transformDirection(world.matrixWorld);
    cam.position.copy(c).addScaledVector(d, dist);
    cam.up.copy(new THREE.Vector3(0, 0, 1).transformDirection(world.matrixWorld));
    cam.lookAt(c);
    cam.near = dist / 200; cam.far = dist * 4 + 5;
    cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    renderer.render(scene, cam);
    return renderer.domElement.toDataURL('image/png');
  };
  // `also`: ids of fixtures or parts the close-up should take in as well (beside the tool and what moved)
  // `only`: the close-up takes in the named items alone (not the tool, not what moved); `from`: where it looks from
  const sceneReport = (pictures, also = [], { only = false, from = [0.35, -1, 0.7] } = {}) => {
    const parts = (cell.parts ?? []).filter(it => !it.fills).map(it => { const to = agentHooks.partNow(it.id); return to && partReport(it.id, it.pose_table.xyz_m, to); })
      .filter(p => p && p.moved_mm >= 0.5);
    let shot, shot_close;
    if (pictures) {
      world.updateMatrixWorld(true);
      const t = cell.table;
      const corner = (x, y, z) => world.localToWorld(new THREE.Vector3(x, y, z));
      const whole = new THREE.Box3().setFromPoints(t?.min_table_m
        ? [corner(t.min_table_m[0], t.min_table_m[1], 0), corner(t.max_table_m[0], t.max_table_m[1], 0.35)]
        : [corner(0, 0, 0), corner(1.2, 0.6, 0.35)]);
      shot = look(whole, [0.35, -1, 0.8]);                 // from the front, a little to the right, above
      const near = new THREE.Box3();
      for (const id of [...(only ? [] : parts.map(p => p.id)), ...also]) { const n = partNodes.get(id); if (n) near.expandByObject(n); }
      if (flangeGroup && !(only && also.length)) near.expandByObject(flangeGroup);
      if (!near.isEmpty()) shot_close = look(near, from);
      renderer.render(scene, camera);                      // the user's own view back at once
    }
    return { log: runLog.slice(-200), parts_moved: parts, real: host?.realNotes() ?? [], fills: { ...(host?.state.fills ?? {}) }, ...agentHooks.state(), stale: reloadWaiting, shot, shot_close };
  };
  // pictures of the scene as it stands, with no run: for whoever drives the page from outside (scripts/shot.mjs)
  window.sceneShots = (ids = [], opts = {}) => sceneReport(true, ids, opts);
  agentHooks.recordFailure = failure => {
    try {
      fetch('/__run/record', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Microfactory': 'chat' },
        body: JSON.stringify({ app: cell.application, record: { ...failure, when: new Date().toISOString(), ...sceneReport(true) } }),
      }).catch(() => {});
    } catch (e) { console.warn('the failed run could not be recorded', e); }
  };

  // ---------- runs the agent asks for (agent-run.js, scripts/run-step.mjs) ----------
  startAgentRuns({
    app: cell.application,
    run: async job => {
      if (running) return { ok: false, error: 'a run is already in progress in the viewer: wait for it or ask the user to stop it' };
      const all = await (await fetch(`/__steps?app=${encodeURIComponent(cell.application)}`)).json();
      const list = job.loop ? stepsPanel.loopSteps() : job.steps.map(id => all.find(s => s.id === id) ?? { missing: id });
      const missing = list.filter(s => s.missing).map(s => s.missing);
      if (missing.length) return { ok: false, error: `no such step: ${missing.join(', ')} — this application has: ${all.map(s => s.id).join(', ') || 'none'}` };
      if (!list.length) return { ok: false, error: job.loop ? 'the loop is empty' : 'no step was named' };
      if (job.reset) agentHooks.resetScene();
      // --prepared: the loop's steps that come before the first one asked for are done first, unseen
      const prepare = job.prepared && !job.loop ? stepsPanel.stepsBefore(list[0].id) : [];
      const speedSel = document.getElementById('speedSel'), speed0 = speedSel.value;
      if (job.fast) { speedSel.value = speedSel.options[speedSel.options.length - 1].value; speedSel.dispatchEvent(new Event('change')); }
      const t0 = performance.now();
      let out;
      try { out = await runSteps(cell.application, list, mountToolTracked, job.loop ? 'loop' : list.length > 1 ? 'steps' : 'step', { prepare }); }
      finally { if (job.fast) { speedSel.value = speed0; speedSel.dispatchEvent(new Event('change')); } }
      return { ...out, ran: list.map(s => s.id), seconds: Math.round((performance.now() - t0) / 100) / 10, ...sceneReport(job.shot) };
    },
  });

  status(`${cell.name} — ready`);
  loaded();
}
main().catch(e => { const m = status(/^cannot load the cell/.test(document.getElementById('status').textContent) ? document.getElementById('status').textContent : 'load failed: ' + e.message); loaded(m); console.error(e); });

// ---------- hover tooltip ----------
const ray = new THREE.Raycaster();
const tipEl = document.getElementById('tip');
addEventListener('pointermove', ev => {
  ray.setFromCamera(viewPoint(ev), camera);
  const hits = ray.intersectObjects(world.children, true).filter(h => h.object.visible && !(h.object.material?.transparent && h.object.material.opacity < 0.2));
  let name = null, on = null;
  for (const h of hits) {
    let o = h.object;
    while (o && !o.userData.itemName) o = o.parent;
    if (o) { name = o.userData.itemName; on = o; break; }
  }
  styles.hover(on);
  if (name) {
    tipEl.textContent = name;
    tipEl.style.display = 'block';
    tipEl.style.left = (ev.clientX + 14) + 'px';
    tipEl.style.top = (ev.clientY + 10) + 'px';
  } else tipEl.style.display = 'none';
});

// the view follows its box: the window resizing
new ResizeObserver(() => {
  if (!viewW() || !viewH()) return;
  camera.aspect = viewW() / viewH();
  camera.updateProjectionMatrix();
  renderer.setSize(viewW(), viewH());
}).observe(appEl);

const clock = new THREE.Clock();
const stepLineEl = document.getElementById('stepline');
// what every frame does to the view: flying, the orbit's easing, the hose signs, and drawing
const drawFrame = dt => {
  agentHooks.moveFingers?.(dt);
  styles.refresh();
  updateFly(dt);
  controls.update();
  agentHooks.drawHose?.();
  // (a driver with no screen — scripts/shot.mjs — sets this while nobody looks: drawing every frame in
  // software takes the processor the loading and the run need. It draws when it wants a picture.)
  if (!window.MICROFACTORY_NO_DRAW && !unseen) renderer.render(scene, camera);
};
agentHooks.drawFrame = drawFrame;
agentHooks.running = () => running;
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  if (film.filming) return;       // the page is being recorded: the recorder turns the clock and asks for each frame (film.js)
  host?.update(dt);
  if (host?.state.busy && host.state.current && !unseen) {
    const el = ((performance.now() - host.state.currentSince) / 1000).toFixed(1);
    stepLineEl.textContent = `▶ ${host.state.current} · ${el} s`;
  }
  drawFrame(dt);
});

// ---------- live reload (serve.py) ----------
(async () => {
  let gen = -1;
  for (;;) {
    try {
      const r = await pollFetch(`/__reload?gen=${gen}`);
      if (!r) continue;               // the tab was hidden: wait until it is shown
      if (!r.ok) return;
      const g = parseInt(await r.text(), 10);
      if (gen !== -1 && g > gen) {
        reloadWaiting = true;         // (a run an agent asks for meanwhile says that it used the old files)
        location.reload();
      }
      gen = g;
    } catch { await new Promise(res => setTimeout(res, 2000)); }
  }
})();
