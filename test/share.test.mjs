// The shareable edition (an artifact page that asks for no access to a
// computer): what its build puts out, and that the page engine, over the
// pack AS BUILT, gives the viewer everything it asks of a server — up to
// running a step of the starter application to its end, with the physics
// the pack carries. No browser here: the viewer's requests are made
// through engineFetch as the page makes them, and the scene is built in
// node as scripts/headless-cell.mjs builds it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, readdirSync, statSync, mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { engineFetch } from '../viewer/engine-bridge.js';
import { createMemoryStore } from '../viewer/page-store.js';
import { ROUTES } from '../viewer/page-engine.js';
import { zipRead } from '../viewer/zip.js';
import { createShare, packLoader, memoryStorage, safeStorage, saveName, downloadWords, measureText, resetFiles, startPage, onePage, packWins } from '../viewer/share.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// The build is made from the repository (git says what is tracked): in a
// workspace the installed app made there is nothing to build.
const CHECKOUT = existsSync(join(ROOT, '.git'));
let mj = true;
try { await import('@mujoco/mujoco'); } catch { mj = false; }
const BUILT = CHECKOUT && mj;          // the share build carries MuJoCo's physics from node_modules
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const HEAD = { 'X-Microfactory': 'chat', 'Content-Type': 'application/json' };
const PAGE = 'https://host.example/a/xyz/';

// (node says that stripping types from the step files is experimental, every time)
const warn = process.emitWarning;
process.emitWarning = (w, ...rest) => { if (!String(w?.message ?? w).includes('stripTypeScriptTypes')) warn.call(process, w, ...rest); };

// ---- the share build, made once ----
let out = null, pack = null, said = '';
before(() => {
  if (!BUILT) return;
  out = mkdtempSync(join(ROOT, 'dist-test-'));
  // (--dirty: the tests are of the working tree, committed or not; a plain --share build insists on a clean one)
  said = execFileSync('node', ['scripts/build-artifact.mjs', '--share', '--dirty', '--out', out.slice(ROOT.length)], { cwd: ROOT, encoding: 'utf8' });
  pack = JSON.parse(readFileSync(join(out, 'ws/files.json'), 'utf8'));
});
after(() => {
  for (const d of [out]) if (d) { rmSync(d, { recursive: true, force: true }); rmSync(d + '-report.txt', { force: true }); }
});
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));

// The page, as share.js puts it together, over the built pack: the carried
// files are read from the build's folder where the page would fetch them.
function share(more = {}) {
  const s = createShare({
    pack, store: createMemoryStore(),
    readText: async ref => readFileSync(join(out, ref), 'utf8'),
    engine: { hold: 300 },
    ...more,
  });
  let network = 0;
  const fetch2 = engineFetch(s.engine, async () => { network++; return new Response('from the network'); }, { pageUrl: PAGE });
  return { ...s, fetch2, network: () => network };
}

test('the share build is the page with its own entry: it asks for no access to a computer and for no assistant', { skip: !BUILT }, () => {
  assert.match(said, /the page \+ \d+ files/);
  const page = readFileSync(join(out, 'index.html'), 'utf8');
  assert.ok(page.startsWith('<title>Microfactory</title>'), 'the title comes first');
  assert.ok(!/<!doctype|<html|<head|<body/i.test(page), 'the page must not carry its own document tags');
  assert.ok(!/claude-artifacts-manifest|full-access/.test(page), 'it asks for no access to the computer');
  assert.ok(page.indexOf('type="importmap"') < page.indexOf('type="module"'), 'the import map must come before the first module');
  assert.match(page, /<script type="module" src="\.\/viewer\/share\.js"><\/script>\s*$/, 'the shareable entry, and only it');
  assert.ok(!/src="\.\/app\.js"/.test(page), 'app.js is loaded by share.js, after the engine is up');
  assert.match(page, /window\.MICROFACTORY_BUILD = \{[^}]*"edition":"share"\}/);
  assert.match(page, /accept="\.microfactory,\.zip"/, 'an export saved as .zip must be offered by the file picker');

  const publish = JSON.parse(readFileSync(join(out, 'publish.json'), 'utf8'));
  assert.deepEqual(publish.capabilities, { downloads: true }, 'saving a file, and nothing else: no assistant, no access to a computer');
  assert.equal(publish.title, 'Microfactory');
  assert.ok(!/desktop app|assistant/.test(publish.description), 'the description must not promise an installed app or an assistant');
  assert.equal(publish.file_path, `${out.slice(ROOT.length)}/index.html`);
  const names = Object.keys(publish.files);
  for (const need of ['viewer/share.js', 'viewer/app.js', 'viewer/page-engine.js', 'viewer/page-fs.js', 'viewer/page-store.js', 'viewer/zip.js', 'viewer/engine-bridge.js', 'ws/files.json', 'ws/mujoco.wasm.txt'])
    assert.ok(names.includes(need), `${need} is missing`);
  for (const [name, from] of Object.entries(publish.files)) {
    assert.match(name, /^(viewer\/[\w.-]+\.js|ws\/files\.json|ws\/b\/\d+\.txt|ws\/mujoco\.wasm\.txt)$/, `${name} is not something the page carries`);
    assert.ok(existsSync(join(ROOT, from)), `${name} was not built`);
  }
  // nothing shipped asks for the desktop, in code (comments may name the other edition)
  for (const f of names.filter(n => n.startsWith('viewer/'))) {
    const code = readFileSync(join(out, f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.ok(!/use\(\s*['"]desktop['"]\s*\)|full-access/.test(code), `${f} asks for access to the computer`);
  }
});

test('the share pack carries only what the page reads — tracked files of the robot, the starter, the guides — meshes gzip\'d, and MuJoCo\'s physics', { skip: !BUILT }, () => {
  const tracked = new Set(execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n'));
  const starter = JSON.parse(readFileSync(join(ROOT, 'artifact.json'), 'utf8')).starter;
  for (const f of pack.files) {
    assert.ok(tracked.has(f.path), `${f.path} is not tracked`);
    assert.match(f.path, /^(cell_fr3\/|applications\/|guides\/|recipes\/|viewer\/cell\.d\.ts$)/, `${f.path} is not something the page reads`);
    assert.ok(!/(^|\/)(materials|chats|print|\.backups|\.claude|node_modules|scripts|test)\//.test(f.path) && !/\.(step|stp|wasm|py)$/i.test(f.path), `${f.path} must not be given away`);
    if (f.path.startsWith('applications/')) assert.ok(starter.includes(f.path.split('/')[1]), `${f.path}: not a starter application`);
    assert.ok(('text' in f) !== ('bin' in f), f.path);
    if (f.bin) assert.equal(f.enc, 'gzip', `${f.path}: a mesh travels gzip'd`);
    if (f.text) assert.ok(!f.text.includes(homedir()), `${f.path} names this computer's home folder`);
  }
  for (const need of ['cell_fr3/robot.json', 'cell_fr3/arm/meshes/base_link.glb', 'guides/agent.md', 'guides/steps.md', 'viewer/cell.d.ts', ...starter.map(id => `applications/${id}/application.json`)])
    assert.ok(pack.files.some(f => f.path === need), `${need} is missing from the pack`);
  assert.ok(pack.files.some(f => f.path.startsWith('recipes/')), 'the recipes are missing');
  // the physics: one exact version (the module comes from the CDN at it), and bytes that are the installed ones
  assert.match(pack.mujoco.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pack.mujoco.version, JSON.parse(readFileSync(join(ROOT, 'node_modules/@mujoco/mujoco/package.json'), 'utf8')).version);
  assert.deepEqual({ wasm: pack.mujoco.wasm, enc: pack.mujoco.enc }, { wasm: 'ws/mujoco.wasm.txt', enc: 'gzip' });
  assert.equal(pack.mujoco.sha, sha(readFileSync(join(ROOT, 'node_modules/@mujoco/mujoco/mujoco.wasm'))));
  // the Artifact tool's limits: 16 MB a text file, 255 files and 64 MB a publish
  const all = walk(out);
  for (const f of all) assert.ok(statSync(f).size <= 16e6, `${f.slice(out.length + 1)} is over the limit for one file`);
  assert.ok(all.reduce((s, f) => s + statSync(f).size, 0) < 64e6 && all.length <= 255, 'over the publish limits');
  for (const f of all.filter(f => /\.(js|html|json)$/.test(f))) assert.ok(!readFileSync(f, 'utf8').includes(homedir()), `${f} names this computer's home folder`);
});

test('a build is asked for by name: with neither --live nor --share nothing is built', { skip: !BUILT }, () => {
  assert.throws(() => execFileSync('node', ['scripts/build-artifact.mjs'], { cwd: ROOT, encoding: 'utf8', stdio: 'pipe' }), /say which page to build: --live .* or --share/);
});

test('every request the viewer makes of its server is one the page engine answers', () => {
  const dir = join(ROOT, 'viewer');
  for (const f of readdirSync(dir).filter(f => f.endsWith('.js'))) {
    const code = readFileSync(join(dir, f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    for (const m of code.matchAll(/['"`](\/__[a-z]+(?:\/[a-z]+)*)/g))
      assert.ok(ROUTES.includes(m[1]) || ROUTES.some(r => r.startsWith(m[1] + '/')), `viewer/${f} requests ${m[1]}`);
  }
});

test('the page engine over the built pack answers as the server does: files, the API, meshes byte for byte, many at once, aborts', { skip: !BUILT }, async () => {
  const { fetch2, network } = share();
  const apps = await (await fetch2('/__applications')).json();
  assert.deepEqual(apps.map(a => a.id), JSON.parse(readFileSync(join(ROOT, 'artifact.json'), 'utf8')).starter, 'the starter application, and only it');
  const robot = await (await fetch2('../cell_fr3/robot.json')).json();
  assert.ok(robot.arm && robot.table, 'a file of the pack, as the viewer asks for it');

  // every mesh the pack names arrives byte for byte — inflated on the way — also as three's loader asks (a Request, an absolute address)
  for (const f of pack.files.filter(f => f.bin)) {
    const r = await fetch2(new Request(new URL('../' + f.path, PAGE + 'index.html').href));
    assert.equal(r.status, 200, f.path);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), readFileSync(join(ROOT, f.path)), `${f.path} changed on the way`);
  }
  // and every text file
  for (const f of pack.files.filter(f => 'text' in f))
    assert.deepEqual(Buffer.from(await (await fetch2('/' + f.path + '?v=1')).arrayBuffer()), readFileSync(join(ROOT, f.path)), f.path);

  // the steps, as the server lists them, and a step's source
  const steps = await (await fetch2(`/__steps?app=${apps[0].id}`)).json();
  const manifest = JSON.parse(readFileSync(join(ROOT, `applications/${apps[0].id}/application.json`), 'utf8'));
  for (const id of manifest.loop.steps) assert.ok(steps.some(s => s.id === id && s.tool), `the loop's step ${id} is not listed`);
  assert.match(await (await fetch2(`/applications/${apps[0].id}/steps/${steps[0].id}.ts?v=${Date.now()}`)).text(), /export default async function/);

  // what changes files or runs steps needs the page's own header, as in a browser
  assert.equal((await fetch2('/__run/next?app=demo-application&page=t')).status, 403);
  const bad = await fetch2('/__loop/save', { method: 'POST', headers: HEAD, body: JSON.stringify({ app: 'no-such-app', steps: [] }) });
  assert.equal(bad.status, 400);
  assert.equal((await fetch2('/no/such/file.json')).status, 404);
  assert.equal((await fetch2(`../applications/${apps[0].id}/robots/no-such-robot.json`)).status, 404, 'a robot the application was never taught on');

  const many = await Promise.all(Array.from({ length: 24 }, (_, i) =>
    fetch2(i % 2 ? '/__applications' : '../cell_fr3/robot.json').then(r => r.json())));
  many.forEach((m, i) => assert.equal(Array.isArray(m), i % 2 === 1, `answer ${i} went to the wrong request`));

  // a long poll is held, not answered at once with nothing; it can be dropped
  const gen = parseInt(await (await fetch2('/__reload?gen=-1')).text(), 10);
  const t0 = performance.now();
  assert.equal(parseInt(await (await fetch2(`/__reload?gen=${gen}`)).text(), 10), gen);
  assert.ok(performance.now() - t0 >= 250, 'a poll with nothing new must be held');
  const ctl = new AbortController();
  const waiting = fetch2('/__reload?gen=99999999999', { signal: ctl.signal });
  ctl.abort();
  await assert.rejects(waiting, { name: 'AbortError' });

  // the page's own files and the CDN are not the engine's
  await fetch2(PAGE + 'viewer/app.js');
  await fetch2('https://cdn.jsdelivr.net/npm/sucrase@3.35.0/+esm');
  assert.equal(network(), 2);
});

test('what the viewer changes is kept over the pack and found again by the next page; an export goes back in; reset puts the original back', { skip: !BUILT }, async () => {
  const store = createMemoryStore();
  const a = share({ store });
  const id = (await (await a.fetch2('/__applications')).json())[0].id;
  const manifestPath = `applications/${id}/application.json`;
  const original = readFileSync(join(ROOT, manifestPath));
  const loop = JSON.parse(original).loop.steps;
  assert.ok(loop.length > 1, 'the starter needs a loop of several steps for this');
  const turned = [...loop.slice(1), loop[0]];
  const gen0 = a.engine.generation();
  assert.deepEqual(await (await a.fetch2('/__loop/save', { method: 'POST', headers: HEAD, body: JSON.stringify({ app: id, steps: turned }) })).json(), { ok: true });
  assert.equal(a.engine.generation(), gen0, 'the page\'s own save must not reload it');
  assert.equal(a.fs.origin(manifestPath), 'changed');

  // "after a reload": another page over the same store
  const b = share({ store });
  await b.fs.ready;
  assert.deepEqual((await (await b.fetch2('../' + manifestPath)).json()).loop.steps, turned);

  // Export: one zip, named as the server names it; saved as .zip it is imported under the same id
  const r = await b.fetch2(`/__applications/export?app=${id}`, { headers: { 'X-Microfactory': 'chat' } });
  assert.equal(r.status, 200);
  const fileName = r.headers.get('X-Microfactory-File');
  assert.match(fileName, new RegExp(`^${id}-\\d{8}-\\d{6}\\.microfactory$`));
  const zip = new Uint8Array(await r.arrayBuffer());
  const entries = await zipRead(zip);
  const packed = pack.files.filter(f => f.path.startsWith(`applications/${id}/`)).map(f => f.path.slice(`applications/${id}/`.length)).sort();
  assert.deepEqual(entries.map(e => e.name).sort(), packed, 'the export holds the application\'s files');
  const send = (name, existing) => b.fetch2(`/__applications/import?name=${encodeURIComponent(name)}&existing=${existing}`,
    { method: 'POST', headers: { 'X-Microfactory': 'chat', 'Content-Type': 'application/octet-stream' }, body: zip }).then(x => x.json());
  const same = await send(saveName(fileName), 'ask');
  assert.deepEqual({ exists: same.exists, identical: same.identical, id: same.id }, { exists: true, identical: true, id }, JSON.stringify(same));
  const copy = await send(saveName(fileName), 'copy');
  assert.ok(copy.id && copy.id !== id && !copy.error, JSON.stringify(copy));
  assert.deepEqual((await (await b.fetch2('/__applications')).json()).map(x => x.id).sort(), [id, copy.id].sort());

  // Reset to original: the application's files as the pack has them; what came with an imported one from elsewhere is not touched
  await b.fs.write(`applications/${id}/chats/assistant.json`, '{"events": []}\n');
  await b.fs.write(`applications/${id}/steps/mine.ts`, '// mine\n');
  await b.fs.remove(`applications/${id}/layout.json`);
  const back = await resetFiles(b.fs, store, id);
  assert.deepEqual(back, [manifestPath, `applications/${id}/layout.json`, `applications/${id}/steps/mine.ts`].sort());
  assert.deepEqual(Buffer.from(await b.fs.read(manifestPath)), original);
  assert.ok(b.fs.exists(`applications/${id}/layout.json`) && !b.fs.exists(`applications/${id}/steps/mine.ts`));
  assert.ok(b.fs.exists(`applications/${id}/chats/assistant.json`), 'what is not the application\'s own files stays');
  assert.ok(b.fs.exists(`applications/${copy.id}/application.json`), 'another application is not touched');
});

// ---- the cell, built from what the page engine answers ----
// As scripts/headless-cell.mjs builds it from the disk (which mirrors main()
// in viewer/app.js), but every file — the manifest, the meshes, the
// collision shapes, the step — and MuJoCo's physics itself come through
// the page's fetch.
async function openCellThrough(fetch2, app) {
  const THREE = await import('three');
  const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
  const IK = await import('../viewer/ik.js');
  const { loadCell } = await import('../viewer/cell-data.js');
  const { createHost } = await import('../viewer/cell-host.js');
  const { createMjWorld } = await import('../viewer/mj-world.js');
  const { shapeFromObject } = await import('../viewer/capsules.js');
  const { partReport } = await import('../viewer/agent-run.js');

  // exactly app.js: readJson throws on a missing file, meshes are asked relative to the page
  const cell = await loadCell(async p => {
    const r = await fetch2('../' + p);
    if (!r.ok) throw new Error(`${p}: not found`);
    return r.json();
  }, app, null);
  const buffer = async p => {
    const r = await fetch2('../' + p);
    if (!r.ok) throw new Error(`${p}: ${r.status}`);
    return r.arrayBuffer();
  };
  const loader = new GLTFLoader(), glbs = new Map();
  const loadGlb = path => {
    if (!glbs.has(path)) glbs.set(path, buffer(path).then(buf => new Promise((res, rej) => loader.parse(buf, '', g => res(g.scene), rej))));
    return glbs.get(path).then(scene => scene.clone());
  };
  // the installed app's and the page's branch of app.js: the version asked of the "workspace", the physics handed over as bytes
  const MJ = '/node_modules/@mujoco/mujoco/';
  const pkg = await (await fetch2(MJ + 'package.json')).json();
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const wasmBinary = await (await fetch2(MJ + 'mujoco.wasm')).arrayBuffer();
  const mjmod = await (await import('@mujoco/mujoco')).default({ wasmBinary });

  const applyPose = (obj, pose) => {
    obj.position.fromArray(pose.xyz_m);
    obj.quaternion.setFromEuler(new THREE.Euler(pose.rpy[0], pose.rpy[1], pose.rpy[2], 'ZYX'));
  };
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  const partNodes = new Map(), spins = [], armCapsules = [];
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
  flangeGroup.position.fromArray([0, 0, 0.1]);
  parent.add(flangeGroup);
  async function loadItems(list, group) {
    for (const it of list ?? []) {
      const holder = new THREE.Group();
      applyPose(holder, it.pose_table ?? it.pose_flange ?? { xyz_m: [0, 0, 0], rpy: [0, 0, 0] });
      if (it.mesh) holder.add(await loadGlb(it.mesh));
      else { const ph = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.01)); ph.position.z = 0.005; holder.add(ph); }
      if (it.id) partNodes.set(it.id, holder);
      group.add(holder);
    }
  }
  const fixtures = new THREE.Group(); world.add(fixtures);
  const parts = new THREE.Group(); world.add(parts);
  await loadItems(cell.fixtures, fixtures);
  await loadItems(cell.parts, parts);
  const stack = new THREE.Group(); flangeGroup.add(stack);
  await loadItems(cell.flange_stack, stack);
  const toolHolder = new THREE.Group(); flangeGroup.add(toolHolder);
  let mountedId = null, toolCapsules = [];
  async function mountTool(id) {
    toolHolder.clear();
    mountedId = id;
    const t = cell.tools.find(x => x.id === id);
    if (t?.mesh) {
      toolHolder.add(await loadGlb(t.mesh));
    }
    toolCapsules = [...stack.children, ...toolHolder.children].map(c => shapeFromObject(c)).filter(Boolean);
  }
  await mountTool(cell.mounted_tool);
  const ge = cell.guard.envelope_mm, gext = (cell.guard.wall_extensions_mm?.right_wall ?? 0) / 1000;
  const guardBox = { x0: ge.x_min_mm / 1000, x1: ge.x_max_mm / 1000 + gext, y0: ge.y_min_mm / 1000, y1: ge.y_max_mm / 1000, z1: ge.z_max_mm / 1000 };
  const mjWorld = await createMjWorld({ getToolId: () => mountedId, mj: mjmod, cellData: cell, armCapsules, toolCapsules, guardBox, loadStlBuffer: buffer });
  const log = [];
  const e = cell.guard.envelope_mm, ext = (cell.guard.wall_extensions_mm?.right_wall ?? 0) / 1000;
  const host = createHost({
    cellData: cell, spins, flangeGroup, worldGroup: world, partNodes,
    mountMat: IK.fromXyzRpy(cell.arm.mount_table.xyz_m, cell.arm.mount_table.rpy),
    getToolId: () => mountedId,
    onLog: m => log.push(String(m).trim()),
    guardBox: { x0: e.x_min_mm / 1000, x1: e.x_max_mm / 1000 + ext, y0: e.y_min_mm / 1000, y1: e.y_max_mm / 1000, z1: e.z_max_mm / 1000 },
    armCapsules, getToolCapsules: () => toolCapsules, getMjWorld: () => mjWorld,
  });
  host.setSpeed(1e6);
  host.snapJointsDeg(cell.arm.start_deg ?? [-95.8, -109.03, -35.38, -125.69, 89.91, 61.48]);
  const partNow = id => {
    world.updateMatrixWorld(true);
    const p = world.worldToLocal(partNodes.get(id).getWorldPosition(new THREE.Vector3()));
    return [p.x, p.y, p.z];
  };
  return {
    cell, host, mjWorld, tool: () => mountedId,
    /** Run steps as the viewer does: listed by the engine, their source fetched, types stripped, imported. */
    async run(ids) {
      const steps = await (await fetch2(`/__steps?app=${encodeURIComponent(app)}`)).json();
      const missing = ids.filter(id => !steps.some(s => s.id === id));
      if (missing.length) return { ok: false, error: `no such step: ${missing.join(', ')} — this application has: ${steps.map(s => s.id).join(', ') || 'none'}` };
      log.length = 0;
      host.reset();
      const t0 = performance.now();
      let res = { ok: true }, now = null;
      try {
        for (const [i, id] of ids.entries()) {
          now = id;
          log.push(`▶ ${id}`);
          const meta = steps.find(s => s.id === id);
          if (meta.tool && meta.tool !== mountedId) { await mountTool(meta.tool); await mjWorld.rebuildTool(toolCapsules); }
          const src = await (await fetch2(`/applications/${app}/steps/${id}.ts?v=${Date.now()}`)).text();
          const js = stripTypeScriptTypes(src, { mode: 'transform' });
          const mod = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64') + `#${id}-${Date.now()}`);
          if (i === 0 && mod.entry?.joints_deg) host.snapJointsDeg(mod.entry.joints_deg);
          let done = false, err = null;
          mod.default(host.api, host.ctx).then(() => { done = true; }, x => { err = x; done = true; });
          while (!done) { host.update(0.05); await new Promise(r => setImmediate(r)); }
          if (err) throw err;
          log.push(`✓ ${id}`);
        }
      } catch (x) {
        log.push('✗ ' + x.message);
        res = { ok: false, step: now, error: x.message };
      }
      const moved = (cell.parts ?? []).map(it => partReport(it.id, it.pose_table.xyz_m, partNow(it.id))).filter(p => p.moved_mm >= 0.5);
      return { ...res, ran: ids, seconds: Math.round((performance.now() - t0) / 100) / 10, log: log.slice(-200), parts_moved: moved,
        held: host.state.held ?? null, io: { ...(host.state.io ?? {}) }, tool: mountedId,
        joints_deg: spins.map(sp => Math.round(THREE.MathUtils.radToDeg(sp.rotation.z) * 100) / 100), stale: false };
    },
  };
}

test('the starter\'s first step runs to its end on nothing but the page engine — and ends where it ends from the repository; the scene is measured in words', { skip: !BUILT }, async () => {
  const { openCell } = await import('../scripts/headless-cell.mjs');
  const { fetch2 } = share();
  const id = (await (await fetch2('/__applications')).json())[0].id;
  const scene = await openCellThrough(fetch2, id);
  const first = scene.cell.loop.steps[0];

  // ---- the step, to "step done" ----
  const res = await scene.run([first]);
  assert.ok(res.ok, `${first} FAILED through the page engine: ${res.error}\n  ${res.log.slice(-8).join('\n  ')}`);
  assert.equal(res.log.at(-1), `✓ ${first}`);
  assert.ok(res.parts_moved.length >= 1, 'the step moved nothing');
  // the same step on the repository's files with node's own MuJoCo: the same parts end in the same places
  const disk = await (await openCell(id)).run([first]);
  assert.ok(disk.ok, disk.error);
  assert.deepEqual(res.parts_moved.map(p => p.id), disk.parts_moved.map(p => p.id));
  res.parts_moved.forEach((p, i) => p.to_m.forEach((v, k) => assert.ok(Math.abs(v - disk.parts_moved[i].to_m[k]) < 0.0005, `${p.id} ${'xyz'[k]}: ${v} here, ${disk.parts_moved[i].to_m[k]} from the repository`)));
  assert.deepEqual(res.joints_deg.map(Math.round), disk.joints_deg.map(Math.round));

  // ---- the scene in words (scripts/scene.mjs prints this): measured values, mm and degrees, table frame ----
  const target = res.parts_moved[0].id;
  const probe = id => scene.mjWorld.probePoints(id);
  const told = { measured: measureText(scene.host, [target], { tool: scene.tool(), probe }), all: measureText(scene.host, [], { tool: scene.tool(), probe }) };
  const it = scene.host.ctx.part(target);
  const mm = v => (Math.round(v * 10000) / 10).toFixed(1);
  assert.ok(told.measured.includes(`part ${target}`), told.measured);
  assert.ok(told.measured.includes(`top centre (${mm(it.topCenter[0])}, ${mm(it.topCenter[1])}, ${mm(it.topCenter[2])}) mm`), told.measured);
  assert.match(told.measured, /long top edge at -?\d+\.\d°/);
  assert.match(told.measured, /fills x -?\d+\.\d\.\.-?\d+\.\d, y .* mm along the table's axes/);
  assert.match(told.measured, /arm: joints \[(-?\d+\.\d\d(, )?){6}\] deg; tool on the flange: \w+; holding: nothing/);
  for (const f of scene.cell.fixtures) assert.ok(told.all.includes(`fixture ${f.id}: top centre (`), `${f.id} is missing from the whole-scene listing`);
  assert.match(measureText(scene.host, ['no-such-thing'], {}), /no-such-thing: no fixture or part has this id — this application has: /);
  assert.match(measureText(scene.host, [], {}), /the physics is not loaded/, 'without collision samples it must not pass origins off as measured');
});

test('MuJoCo\'s physics comes out of the pack as the bytes that were installed', { skip: !BUILT }, async () => {
  const { fetch2 } = share();
  assert.deepEqual(await (await fetch2('/node_modules/@mujoco/mujoco/package.json')).json(), { name: '@mujoco/mujoco', version: pack.mujoco.version });
  const r = await fetch2('/node_modules/@mujoco/mujoco/mujoco.wasm');
  assert.equal(r.status, 200);
  const bytes = new Uint8Array(await r.arrayBuffer());
  assert.equal(bytes.length, pack.mujoco.size);
  assert.equal(sha(bytes), pack.mujoco.sha);
  assert.ok(WebAssembly.validate(bytes), 'not a WebAssembly module');
});

test('a carried file that arrives short is refused, and asked for again the next time', async () => {
  const whole = Buffer.from('twelve bytes').toString('base64');
  let reads = 0, text = whole.slice(0, 8);
  const loader = packLoader(async () => { reads++; return text; });
  const entry = { path: 'a/b.glb', bin: 'ws/b/0.txt', size: 12 };
  await assert.rejects(loader.bin(entry), /a\/b\.glb did not arrive whole/);
  text = whole + '\n';
  assert.equal(Buffer.from(await loader.bin(entry)).toString(), 'twelve bytes');
  await loader.bin(entry);
  assert.equal(reads, 2, 'a mesh is fetched once and kept');
});

test('an export is saved under a name the artifact may save, and a save that did not happen is said in plain words', () => {
  assert.equal(saveName('demo-application-20261127-101500.microfactory'), 'demo-application-20261127-101500.microfactory.zip');
  assert.equal(saveName('x.microfactory.zip'), 'x.microfactory.zip');
  assert.equal(saveName('picture.PNG'), 'picture.PNG');
  assert.match(downloadWords({ code: 'declined' }), /declined/);
  assert.match(downloadWords({ code: 'rate_limited' }), /another save is still waiting/);
  assert.match(downloadWords({ code: 'too_large' }), /too large/);
  assert.match(downloadWords({ code: 'host_unavailable' }), /open Microfactory in a browser or on a computer/);
  for (const code of ['unavailable', 'not_granted', 'capability_disabled', 'something-new', undefined]) assert.equal(downloadWords(code && { code }), 'saving files is not available in this view');
});

test('storage that throws when touched is replaced by one in memory with the same methods', () => {
  const win = {};
  Object.defineProperty(win, 'localStorage', { get() { throw new Error('The operation is insecure.'); }, configurable: true });
  win.sessionStorage = memoryStorage();
  assert.equal(safeStorage(win, 'localStorage'), false);
  assert.equal(safeStorage(win, 'sessionStorage'), true);
  win.localStorage.setItem('app.last', 'demo-application');
  win.localStorage.setItem('n', 1);
  assert.equal(win.localStorage.getItem('app.last'), 'demo-application');
  assert.equal(win.localStorage.getItem('n'), '1');
  assert.equal(win.localStorage.getItem('nothing'), null);
  assert.equal(win.localStorage.length, 2);
  win.localStorage.removeItem('n');
  assert.equal(win.localStorage.key(0), 'app.last');
  win.localStorage.clear();
  assert.equal(win.localStorage.length, 0);
  // one that can be read but not written (no room at all) is replaced too
  const full = { localStorage: { getItem: () => null, setItem() { throw new Error('QuotaExceededError'); }, removeItem() {} } };
  assert.equal(safeStorage(full, 'localStorage'), false);
  full.localStorage.setItem('a', 'b');
  assert.equal(full.localStorage.getItem('a'), 'b');
});

// ---- the page's own start, with no window.claude, no storage and no IndexedDB ----
// As it is opened from a plain web server. The DOM is the least that
// share.js touches; the viewer itself (app.js needs WebGL) is stood in for.
test('the page starts outside Claude without throwing: the engine behind fetch, saving by the browser\'s own download, a note that nothing is kept', { skip: !BUILT }, async () => {
  const made = [];
  const element = tag => {
    const kids = new Map();
    const el = { tag, children: [], hidden: false, textContent: '', title: '', style: {}, clicked: 0,
      appendChild(c) { el.children.push(c); return c; }, append(...c) { el.children.push(...c); }, remove() { el.removed = true; },
      querySelector(sel) { if (!kids.has(sel)) kids.set(sel, element(sel)); return kids.get(sel); },
      click() { el.clicked++; } };
    made.push(el);
    return el;
  };
  const body = element('body'), known = new Map([['#hint', Object.assign(element('div'), { textContent: 'Fairino FR3 · drag to orbit · WASD to fly · live reload' })]]);
  for (const sel of ['#appSel', '#appExport', '#appImport']) known.set(sel, element(sel));
  const fetched = [];
  const win = {
    fetch: async url => {
      const u = new URL(url);
      fetched.push(u.pathname);
      const file = join(out, u.pathname.replace(/^\/a\/xyz\//, ''));
      return existsSync(file) ? new Response(readFileSync(file)) : new Response('no', { status: 404 });
    },
  };
  win.top = win;
  for (const name of ['localStorage', 'sessionStorage']) Object.defineProperty(win, name, { get() { throw new Error('SecurityError'); }, configurable: true });
  const globals = { window: win, document: { baseURI: PAGE + 'index.html', body, createElement: element, querySelector: sel => known.get(sel) ?? null, getElementById: () => null } };
  const before0 = Object.fromEntries(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, globals);
  let viewerLoaded = 0;
  try {
    await startPage({ viewer: async () => { viewerLoaded++; } });
    const screen = body.children.find(c => c.id === 'setup');
    assert.equal(viewerLoaded, 1, `the page did not get as far as the viewer: ${screen.querySelector('pre').textContent}`);
    assert.equal(screen.hidden, true, 'the loading card must be gone');
    assert.deepEqual(fetched, ['/a/xyz/ws/files.json'], 'only the list is read at the start; meshes come when asked for');

    // storage that throws was made safe before the viewer loads
    win.localStorage.setItem('app.last', 'x');
    assert.equal(win.localStorage.getItem('app.last'), 'x');

    // the viewer's requests are the engine's now; a mesh is fetched from the carried files on the way
    const apps = await (await win.fetch('/__applications')).json();
    assert.equal(apps.length, 1);
    const glb = pack.files.find(f => f.bin);
    assert.equal(sha(new Uint8Array(await (await win.fetch('../' + glb.path)).arrayBuffer())), glb.sha);
    assert.ok(fetched.includes('/a/xyz/' + glb.bin));

    // what app.js reads of its host
    const host = win.microfactoryHost;
    assert.equal(host.fixed, false, 'the link for anyone lets the loop be dragged');
    assert.equal(host.original(apps[0].id), true);
    assert.equal(host.original('something-of-mine'), false);
    // no window.claude: the browser's own download, under the file's own name
    // (the link's address is let go of ten seconds later: that timer is taken aside, not waited for)
    const timeout = globalThis.setTimeout, later = [];
    globalThis.setTimeout = (f, ms) => { later.push(ms); return 0; };
    let where;
    try { where = await host.saveFile('x-20261127-101500.microfactory', new Blob(['zip'])); } finally { globalThis.setTimeout = timeout; }
    assert.deepEqual(later, [10000]);
    const link = made.find(el => el.tag === 'a');
    assert.deepEqual([link.download, link.clicked], ['x-20261127-101500.microfactory', 1]);
    assert.match(link.href, /^blob:/);
    assert.match(where, /^x-20261127-101500\.microfactory — /);
    // the words of the page that spoke of a folder and a server
    assert.equal(known.get('#hint').textContent, 'Fairino FR3 · drag to orbit · WASD to fly · to build your own cell with Claude, tell Claude Code: run https://github.com/microfactorycom/automation-planner');
    assert.match(known.get('#appImport').title, /\.microfactory\.zip/);
    // node has no IndexedDB: changes are kept in memory, and the page says so
    const note = body.children.find(c => c.id === 'pageNote');
    assert.ok(note, 'nothing said about changes not being kept');
    assert.match(note.children[0].textContent, /Use Export to keep your work/);
  } finally {
    for (const [k, d] of Object.entries(before0)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
});

test('inside Claude a save goes through the artifact\'s own function, as a .zip, and a refusal is not tried again', { skip: !BUILT }, async () => {
  const body = { children: [], appendChild(c) { this.children.push(c); return c; } };
  const stub = () => { const kids = new Map(); return { style: {}, querySelector(s) { if (!kids.has(s)) kids.set(s, stub()); return kids.get(s); }, append() {}, appendChild() {}, remove() {} }; };
  const saves = [];
  let answer = async () => ({ status: 'saved' });
  const caps = { downloads: { save: req => { saves.push(req); return answer(); } } };
  const win = {
    fetch: async url => new Response(readFileSync(join(out, new URL(url).pathname.replace(/^\/a\/xyz\//, '')))),
    localStorage: memoryStorage(), sessionStorage: memoryStorage(),
    claude: { use: async name => caps[name] ?? null },
    top: {},                                   // framed: the page is not the top window
  };
  const globals = { window: win, document: { baseURI: PAGE, body, createElement: stub, querySelector: () => null, getElementById: () => null } };
  const before0 = Object.fromEntries(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, globals);
  try {
    await startPage({ viewer: async () => {} });
    const host = win.microfactoryHost, blob = new Blob(['zip']);
    assert.equal(await host.saveFile('x.microfactory', blob), 'x.microfactory.zip — with your downloads');
    assert.deepEqual(saves, [{ filename: 'x.microfactory.zip', data: blob }]);
    answer = async () => { throw { code: 'declined', message: 'no' }; };
    await assert.rejects(host.saveFile('x.microfactory', blob), /the save was declined/);
    assert.equal(saves.length, 2, 'a declined save must not be tried again');
    // the function is not there in this view: inside the frame there is no other way, and it is said
    delete caps.downloads;
    await assert.rejects(host.saveFile('x.microfactory', blob), /saving files is not available in this view/);
  } finally {
    for (const [k, d] of Object.entries(before0)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
  }
});

// ---- what the review of the first version found ----
test('one page at a time keeps the store: a second tab waits for the first to close, and a browser without locks is not held up', async () => {
  // navigator.locks, as far as the page uses it: one holder per name, the rest wait in line
  const held = new Map();
  const locks = {
    request(name, options, fn) {
      return new Promise(resolve => {
        const grant = () => {
          held.set(name, []);
          Promise.resolve(fn({ name })).then(resolve).finally(() => { const next = held.get(name).shift(); held.delete(name); next?.(); });
        };
        if (!held.has(name)) return grant();
        if (options.ifAvailable) return resolve(fn(null));
        held.get(name).push(grant);
      });
    },
  };
  assert.equal(await onePage(locks), 'held');
  let said = 0, second = null;
  const waiting = onePage(locks, () => { said++; }).then(r => { second = r; });
  await new Promise(res => setTimeout(res, 20));
  assert.deepEqual([said, second], [1, null], 'the second page says it is waiting, and does not start');
  // the first tab closes: its lock goes with it
  const next = held.get('microfactory').shift(); held.delete('microfactory'); next();
  await waiting;
  assert.equal(second, 'held', 'then it starts by itself');
  // where there are no locks, they throw, or they never answer: the page starts all the same
  assert.equal(await onePage(undefined), 'none');
  assert.equal(await onePage({ request: () => { throw new Error('SecurityError'); } }), 'none');
  assert.equal(await onePage({ request: () => Promise.reject(new Error('no')) }), 'none');
  assert.equal(await onePage({ request: () => new Promise(() => {}) }, () => {}, { patience: 30 }), 'none');
  // and the page asks before it opens the store
  const src = readFileSync(join(ROOT, 'viewer/share.js'), 'utf8');
  assert.ok(src.indexOf('await onePage(') > 0 && src.indexOf('await onePage(') < src.indexOf("openIdbStore('microfactory')"));
});

test('the build carries only viewer modules git knows, and the shareable edition is refused when it is not its commit', { skip: !BUILT }, () => {
  // git, with one module made a stranger to it: viewer/share.js is on disk and "untracked" — whatever
  // the checkout's real state is. (Nothing is put into viewer/ for this: other tests read that folder meanwhile.)
  const bin = mkdtempSync(join(tmpdir(), 'mf-git-'));
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), `#!/bin/sh
case "$*" in
  "ls-files -- viewer") "${real}" "$@" | grep -v '^viewer/share\\.js$'; exit 0 ;;
  "ls-files --others --exclude-standard -- viewer") "${real}" "$@" | grep -v '^viewer/share\\.js$'; echo viewer/share.js; exit 0 ;;
  *) exec "${real}" "$@" ;;
esac
`, { mode: 0o755 });
  const tmp = mkdtempSync(join(ROOT, 'dist-test-'));
  const run = (...flags) => {
    try { return { ok: true, said: execFileSync('node', ['scripts/build-artifact.mjs', ...flags, '--out', tmp.slice(ROOT.length)], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }) }; }
    catch (e) { return { ok: false, said: String(e.stderr) }; }
  };
  try {
    // a link meant for anyone: a module git does not know stops the build, by name
    const refused = run('--share');
    assert.equal(refused.ok, false);
    assert.match(refused.said, /viewer\/share\.js is not tracked by git: commit it, or build with --dirty/);
    // asked for in so many words, it is built from the working tree — and stamped as not being the commit
    const dirty = run('--share', '--dirty');
    assert.equal(dirty.ok, true, dirty.said);
    assert.ok(existsSync(join(tmp, 'viewer/share.js')));
    assert.match(JSON.parse(readFileSync(join(tmp, 'publish.json'), 'utf8')).build.commit, /^[0-9a-f]+\+dirty$/);
    assert.match(readFileSync(join(tmp, 'index.html'), 'utf8'), /"commit":"[0-9a-f]+\+dirty"/);
    assert.match(dirty.said, /NOT the commit it is stamped with .*viewer\/share\.js \(untracked\)/);
  } finally {
    rmSync(bin, { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true }); rmSync(tmp + '-report.txt', { force: true });
  }
});

// ---- the live edition: the page beside a chat with Claude ----

test('the live build is the folder as it is: every application, uncommitted work too, no chat asked for, and what the page cannot read is left behind and said', { skip: !BUILT }, () => {
  // A folder of its own, as a chat's sandbox has it — here with no commit at
  // all, so everything in it is "uncommitted work" — and a second
  // application beside the starter, with a file the page cannot carry.
  const dir = mkdtempSync(join(tmpdir(), 'mf-live-'));
  try {
    for (const d of ['scripts', 'viewer', 'cell_fr3', 'guides', 'recipes']) execFileSync('cp', ['-R', join(ROOT, d), join(dir, d)]);
    for (const f of ['artifact.json', 'package.json', 'package-lock.json', '.gitignore']) execFileSync('cp', [join(ROOT, f), join(dir, f)]);
    execFileSync('mkdir', [join(dir, 'applications')]);
    for (const id of ['demo-application', 'made-in-the-chat']) {
      execFileSync('cp', ['-R', join(ROOT, 'applications/demo-application'), join(dir, 'applications', id)]);
      for (const d of ['chats', 'materials', 'runs', 'print']) rmSync(join(dir, 'applications', id, d), { recursive: true, force: true });
    }
    writeFileSync(join(dir, 'applications/made-in-the-chat/source.step'), 'ISO-10303-21;');
    writeFileSync(join(dir, 'applications/made-in-the-chat/notes-of-mine.md'), 'never committed');
    // a part designed in the chat has its model beside its STEP: a program, which the page does not carry
    mkdirSync(join(dir, 'applications/made-in-the-chat/print'), { recursive: true });
    writeFileSync(join(dir, 'applications/made-in-the-chat/print/nest.model.py'), 'from build123d import *\n');
    // git ignores every application but the demo (.gitignore): the page shows them all the same —
    // but not what the user gave for the job, nor the records of runs
    assert.equal(execFileSync('git', ['-C', ROOT, 'check-ignore', 'applications/made-in-the-chat'], { encoding: 'utf8' }).trim(), 'applications/made-in-the-chat');
    for (const d of ['materials', 'runs']) { mkdirSync(join(dir, 'applications/made-in-the-chat', d)); writeFileSync(join(dir, 'applications/made-in-the-chat', d, 'kept-here.json'), '{}'); }
    execFileSync('ln', ['-s', join(ROOT, 'node_modules'), join(dir, 'node_modules')]);
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const told = execFileSync('node', ['scripts/build-artifact.mjs', '--live'], { cwd: dir, encoding: 'utf8' });
    const live = join(dir, 'dist/live');
    assert.match(told, /the folder as it is: 2 application\(s\) — .*made-in-the-chat/);
    const page = readFileSync(join(live, 'index.html'), 'utf8');
    assert.match(page, /window\.MICROFACTORY_BUILD = \{[^}]*"edition":"live"\}/);
    assert.match(page, /<script type="module" src="\.\/viewer\/share\.js"><\/script>\s*$/);
    assert.ok(!/claude-artifacts-manifest|full-access/.test(page), 'the live page asks for no access to a computer');
    const publish = JSON.parse(readFileSync(join(live, 'publish.json'), 'utf8'));
    assert.deepEqual(publish.capabilities, { downloads: true }, 'no assistant of its own: the agent is in the chat beside it');
    assert.equal(publish.file_path, 'dist/live/index.html');
    const p = JSON.parse(readFileSync(join(live, 'ws/files.json'), 'utf8'));
    const paths = p.files.map(f => f.path);
    assert.ok(paths.includes('applications/made-in-the-chat/application.json') && paths.includes('applications/made-in-the-chat/notes-of-mine.md'), 'uncommitted work is not in the page');
    assert.ok(paths.includes('applications/demo-application/application.json'));
    assert.ok(!paths.includes('applications/made-in-the-chat/source.step'), 'a STEP source rode along');
    assert.match(readFileSync(join(dir, 'dist/live-report.txt'), 'utf8'), /^left {2}applications\/made-in-the-chat\/print\/nest\.model\.py .*not carried/m);
    assert.match(readFileSync(join(dir, 'dist/live-report.txt'), 'utf8'), /^left {2}applications\/made-in-the-chat\/source\.step .*not carried/m);
    // only what the page reads, as in the shareable edition: no programs, no tests, nothing git ignores
    assert.ok(!paths.some(f => /\.py$|^scripts\/|^test\/|^node_modules|^dist|\/chats\/|\/materials\/|\/runs\//.test(f)), 'something that is not the page\'s rides in the live pack');
    assert.ok(p.mujoco?.wasm && existsSync(join(live, p.mujoco.wasm)));
    // a mesh is carried under a name made from its content, so an unchanged mesh is an unchanged file
    assert.ok(p.files.filter(f => f.bin).every(f => f.bin === `ws/b/${f.sha.slice(0, 10)}.txt`));
    // the first publish sends everything; once that is noted, a change to one step asks for the file list alone
    assert.equal(publish.files_changed, undefined, 'nothing is published from here yet');
    assert.match(told, /the first publish sends "files"/);
    execFileSync('node', ['scripts/build-artifact.mjs', '--live', '--published'], { cwd: dir, encoding: 'utf8' });
    const stepFile = join(dir, 'applications/made-in-the-chat/steps/pick-place-case.ts');
    writeFileSync(stepFile, readFileSync(stepFile, 'utf8') + '\n// changed in the chat\n');
    rmSync(join(dir, 'applications/demo-application/items/holder'), { recursive: true });       // its meshes are still carried: the copy has them
    rmSync(join(dir, 'applications/made-in-the-chat/items/holder'), { recursive: true });    // now nothing carries them
    const again = execFileSync('node', ['scripts/build-artifact.mjs', '--live'], { cwd: dir, encoding: 'utf8' });
    const next = JSON.parse(readFileSync(join(live, 'publish.json'), 'utf8'));
    const gone = Object.keys(next.files_changed).filter(f => next.files_changed[f] === null);
    assert.deepEqual(Object.keys(next.files_changed).filter(f => next.files_changed[f] !== null), ['ws/files.json'], 'only the file list changed');
    assert.equal(next.files_changed['ws/files.json'], 'ws/files.json', 'named from the root the publish call is given');
    assert.equal(next.root, 'dist/live');
    assert.ok(next.files.every(f => existsSync(join(live, f.path))), 'the first publish lists each file by its path under the root');
    assert.equal(gone.length, 2, 'the two meshes nothing carries any more are taken away');
    assert.ok(gone.every(f => /^ws\/b\/[0-9a-f]{10}\.txt$/.test(f) && !existsSync(join(live, f))));
    assert.match(again, /since the last publish: 3 of \d+ files changed/);
    assert.throws(() => execFileSync('node', ['scripts/build-artifact.mjs', '--published'], { cwd: dir, encoding: 'utf8', stdio: 'pipe' }), /--published goes with --live/);
    // ---- the cycle in one command: run, compile, say what to publish ----
    for (const id of ['demo-application', 'made-in-the-chat']) execFileSync('cp', ['-R', join(ROOT, 'applications/demo-application/items/holder'), join(dir, 'applications', id, 'items/holder')]);
    rmSync(join(dir, 'dist/live-published.json'));
    const live1 = spawnSync('node', ['scripts/live.mjs', 'made-in-the-chat'], { cwd: dir, encoding: 'utf8' });
    assert.equal(live1.status, 0, live1.stdout + live1.stderr);
    assert.match(live1.stdout, /^made-in-the-chat: loop DONE — /);
    assert.match(live1.stdout, /^ {2}\w+: moved [\d.]+ mm, now at x /m);
    const call1 = JSON.parse(/^PUBLISH[^\n]*FIRST publish[^\n]*\n(\{.*\})$/m.exec(live1.stdout)[1]);
    assert.deepEqual(Object.keys(call1).sort(), ['capabilities', 'description', 'file_path', 'files', 'icon', 'root', 'title'], 'the first publish: everything, and no address');
    assert.ok(Array.isArray(call1.files) && call1.files.length > 20);
    // once it is published and noted, a change to one step sends the file list alone, to the same address
    writeFileSync(join(dir, 'artifact.local.json'), JSON.stringify({ live: { url: 'https://claude.ai/artifact/abc' } }));
    assert.match(spawnSync('node', ['scripts/live.mjs', '--published'], { cwd: dir, encoding: 'utf8' }).stdout, /^noted:/);
    writeFileSync(stepFile, readFileSync(stepFile, 'utf8') + '// again\n');
    const live2 = spawnSync('node', ['scripts/live.mjs', 'made-in-the-chat'], { cwd: dir, encoding: 'utf8' });
    const call2 = JSON.parse(/^PUBLISH[^\n]*\n(\{.*\})$/m.exec(live2.stdout)[1]);
    assert.deepEqual(call2, { url: 'https://claude.ai/artifact/abc', file_path: 'dist/live/index.html', root: 'dist/live', files: { 'ws/files.json': 'ws/files.json' }, capabilities: { downloads: true } });
    // a loop that fails compiles nothing: the page keeps the last state that ran — and the failure comes with pictures
    writeFileSync(stepFile, readFileSync(stepFile, 'utf8').replace(/export default async function[^{]*\{/, m => m + "\n  throw new Error('broken in the chat');"));
    rmSync(join(live, 'publish.json'));
    const live3 = spawnSync('node', ['scripts/live.mjs', 'made-in-the-chat'], { cwd: dir, encoding: 'utf8' });
    assert.equal(live3.status, 1);
    assert.match(live3.stdout, /made-in-the-chat: loop FAILED at pick-place-case: broken in the chat/);
    assert.match(live3.stdout, /pictures \(open them\): .*made-in-the-chat-headless\.png/);
    assert.match(live3.stdout, /NOT COMPILED/);
    assert.ok(!existsSync(join(live, 'publish.json')), 'a failed loop must not compile');
    assert.equal(spawnSync('node', ['scripts/live.mjs', 'nope'], { cwd: dir, encoding: 'utf8' }).status, 2);
    // the viewer's modules ride as they are in the folder, committed or not
    for (const need of ['viewer/share.js', 'viewer/app.js', 'viewer/page-engine.js']) assert.ok(existsSync(join(live, need)), `${need} is missing`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('in the live edition a newly compiled pack replaces what the browser kept over the old one', async () => {
  const store = createMemoryStore(), storage = memoryStorage();
  // the first start: nothing kept, nothing to drop — the pack is remembered
  assert.equal(await packWins(store, storage, 'aaa'), false);
  await store.set('applications/x/application.json', { bytes: new Uint8Array([1]), time: 1 });
  // the same pack again (a reload): the reordered loop stays
  assert.equal(await packWins(store, storage, 'aaa'), false);
  assert.equal((await store.keys()).length, 1);
  // the agent compiled again: its files are the truth, the stale copy over them goes
  assert.equal(await packWins(store, storage, 'bbb'), true);
  assert.deepEqual(await store.keys(), []);
  assert.equal(storage.getItem('microfactory.pack'), 'bbb');
  // storage that cannot be read or written: every start is a new pack, and nothing throws
  const broken = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } };
  await store.set('a', { bytes: new Uint8Array([1]), time: 1 });
  assert.equal(await packWins(store, broken, 'bbb'), true);
  assert.deepEqual(await store.keys(), []);
});

test('the live page changes nothing that is kept, and says who changes the cell', { skip: !BUILT }, async () => {
  const element = tag => {
    const kids = new Map(), classes = new Set();
    const el = { tag, children: [], hidden: false, textContent: '', title: '', style: {},
      classList: { add: c => classes.add(c), contains: c => classes.has(c) },
      appendChild(c) { el.children.push(c); return c; }, append(...c) { el.children.push(...c); }, remove() {},
      querySelector(sel) { if (!kids.has(sel)) kids.set(sel, element(sel)); return kids.get(sel); } };
    return el;
  };
  const body = element('body'), sub = Object.assign(element('div'), { textContent: 'Fairino FR3 · drag to orbit · WASD to fly · live reload' });
  const known = new Map([['#hint', sub]]);
  for (const sel of ['#appNew', '#appImport', '#appExport', '#steps']) known.set(sel, element(sel));
  const win = {
    fetch: async url => {
      const file = join(out, new URL(url).pathname.replace(/^\/a\/xyz\//, ''));
      return existsSync(file) ? new Response(readFileSync(file)) : new Response('no', { status: 404 });
    },
    localStorage: memoryStorage(), sessionStorage: memoryStorage(),
  };
  win.top = win;
  const globals = { window: win, document: { baseURI: PAGE + 'index.html', body, createElement: element, querySelector: sel => known.get(sel) ?? null, getElementById: () => null } };
  const before0 = Object.fromEntries(Object.keys(globals).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.assign(globalThis, globals);
  let loaded = 0;
  try {
    await startPage({ live: true, viewer: async () => { loaded++; } });
    assert.equal(loaded, 1, `the page did not get as far as the viewer: ${body.children.find(c => c.id === 'setup')?.querySelector('pre').textContent}`);
    assert.match(sub.textContent, /ask Claude in the chat$/);
    assert.ok(!/live reload/.test(sub.textContent));
    assert.equal(win.localStorage.getItem('microfactory.pack'), pack.version, 'which pack the kept changes belong to is remembered');
    assert.ok(!body.children.some(c => c.id === 'pageNote'));
    // nothing in this page makes a change that would have to be kept: those are asked for in the chat
    assert.ok(!known.get('#appNew').hidden && !known.get('#appImport').hidden, 'New and Import stay in sight (app.js switches them off, told by `fixed`)');
    assert.ok(!known.get('#appExport').hidden, 'Export stays: it changes nothing');
    assert.equal(win.microfactoryHost.fixed, true, 'the loop is not dragged here');
    assert.equal(win.microfactoryHost.original('demo-application'), false, 'no "Reset to original": there is nothing of the page\'s own to reset');
  } finally {
    for (const [k, d] of Object.entries(before0)) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k];
  }
});
