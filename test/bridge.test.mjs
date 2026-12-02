// The seam between a page and its engine (viewer/engine-bridge.js): which
// of the page's requests go to the engine, and that they arrive whole —
// driven here against the REAL server, through its pipes — and what a
// mesh must be to be carried by a build.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineFetch, repoPath, toBase64, fromBase64 } from '../viewer/engine-bridge.js';
import { startServer, stopServers } from './serve-stdio.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
after(stopServers);

test('which requests go to the engine: the viewer\'s addresses become repository paths, shipped files and other hosts do not', () => {
  for (const page of ['https://abc.example/', 'https://abc.example/index.html', 'https://host.example/a/xyz/', 'https://host.example/a/xyz/index.html']) {
    const dir = new URL('.', page).href;
    // as written in the viewer (a page at /viewer/ of the repository)
    assert.equal(repoPath('../cell_fr3/robot.json', page), '/cell_fr3/robot.json');
    assert.equal(repoPath('/__steps?app=demo-application', page), '/__steps?app=demo-application');
    assert.equal(repoPath('/applications/x/steps/a.ts?v=1', page), '/applications/x/steps/a.ts?v=1');
    assert.equal(repoPath('../applications/x/items/y/y.glb', page), '/applications/x/items/y/y.glb');
    // the same addresses once a loader has made them absolute against the real page
    assert.equal(repoPath({ url: new URL('../cell_fr3/robot.json', page).href }, page), '/cell_fr3/robot.json', page);
    assert.equal(repoPath(new URL('/__run/next', page).href, page), '/__run/next');
    // the page's own files, the CDN and in-memory addresses stay on the network
    assert.equal(repoPath(dir + 'viewer/app.js', page), null);
    // MuJoCo's compiled physics is read from the workspace, like any file of it
    assert.equal(repoPath('/node_modules/@mujoco/mujoco/mujoco.wasm', page), '/node_modules/@mujoco/mujoco/mujoco.wasm');
    assert.equal(repoPath('https://cdn.jsdelivr.net/npm/sucrase@3.35.0/+esm', page), null);
    assert.equal(repoPath('blob:https://abc.example/1234', page), null);
    assert.equal(repoPath('data:text/plain,hi', page), null);
  }
});

test('bytes survive the pipe encoding, megabytes of them', () => {
  const bytes = new Uint8Array(3_000_001);
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) & 255;
  const back = fromBase64(toBase64(bytes));
  assert.equal(back.length, bytes.length);
  assert.ok(back.every((v, i) => v === bytes[i]));
});

test('the page talks to the real server through its pipes: files, the API, binary meshes, many at once, aborts', async () => {
  const engine = startServer(ROOT);
  try {
    const ready = await engine.ready;
    assert.equal(ready.ready, true);
    let network = 0;
    const fetch2 = engineFetch(engine, async () => { network++; return new Response('from the network'); }, { pageUrl: 'https://host.example/a/xyz/' });

    const apps = await (await fetch2('/__applications')).json();
    assert.ok(apps.some(a => a.id === 'demo-application'), 'the engine lists the applications');
    const robot = await (await fetch2('../cell_fr3/robot.json')).json();
    assert.ok(robot.arm && robot.table, 'a file of the workspace, as the viewer asks for it');

    // a binary mesh arrives byte for byte
    const rel = 'applications/demo-application/items/holder/holder.glb';
    const got = new Uint8Array(await (await fetch2('../' + rel)).arrayBuffer());
    assert.deepEqual(Buffer.from(got), readFileSync(join(ROOT, rel)), 'the mesh changed on the way');

    // what changes files or runs steps needs the page's own header, as in a browser
    assert.equal((await fetch2('/__run/next?app=demo-application&page=t')).status, 403);
    const bad = await fetch2('/__loop/save', { method: 'POST', headers: { 'X-Microfactory': 'chat', 'Content-Type': 'application/json' }, body: JSON.stringify({ app: 'no-such-app', steps: [] }) });
    assert.equal(bad.status, 400, 'a POST with a body reaches the engine');
    assert.equal((await fetch2('/no/such/file.json')).status, 404);

    // requests do not wait for one another: answers are matched to their questions
    const many = await Promise.all(Array.from({ length: 24 }, (_, i) =>
      fetch2(i % 2 ? '/__applications' : '../cell_fr3/robot.json').then(r => r.json())));
    many.forEach((m, i) => assert.equal(Array.isArray(m), i % 2 === 1, `answer ${i} went to the wrong request`));

    // a request can be dropped while it waits
    const ctl = new AbortController();
    const waiting = fetch2('/__reload?gen=99999999999', { signal: ctl.signal });
    ctl.abort();
    await assert.rejects(waiting, { name: 'AbortError' });

    // the page's own files and the CDN are not sent to the engine
    await fetch2('https://host.example/a/xyz/viewer/app.js');
    await fetch2('https://cdn.jsdelivr.net/npm/sucrase@3.35.0/+esm');
    assert.equal(network, 2);
  } finally { engine.kill(); }
});

test('a server that cannot start says why, and requests then fail with that instead of hanging', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'no-engine-'));
  try {
    const engine = startServer(dir);        // no viewer/serve.py in there
    await assert.rejects(engine.ready, /the server stopped \(exit \d+\)/);
    const r = await engineFetch(engine, fetch, { pageUrl: 'https://x.example/' })('/__applications');
    assert.equal(r.status, 502);
    assert.match((await r.json()).error, /the server stopped/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a mesh with anything but geometry in it is refused; cleaning a GLB keeps its shape', async () => {
  const { checkGlb, checkStl } = await import('../scripts/mesh-check.mjs');
  const { cleanGlb } = await import('../scripts/clean-mesh.mjs');
  const glb = new Uint8Array(readFileSync(join(ROOT, 'cell_fr3/arm/meshes/base_link.glb')));
  const ok = checkGlb(glb);
  assert.ok(ok.triangles > 100);
  // the same file with a note slipped into it
  const n = new DataView(glb.buffer).getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + n)));
  json.meshes[0].extras = { note: 'hello' }; json.nodes[0].name = 'secret part';
  const text = new TextEncoder().encode(JSON.stringify(json) + '   '.slice(0, (4 - JSON.stringify(json).length % 4) % 4));
  const noted = new Uint8Array(20 + text.length + glb.length - 20 - n);
  noted.set(glb.subarray(0, 20)); noted.set(text, 20); noted.set(glb.subarray(20 + n), 20 + text.length);
  const dv = new DataView(noted.buffer); dv.setUint32(8, noted.length, true); dv.setUint32(12, text.length, true);
  assert.throws(() => checkGlb(noted), /extras/);
  const cleaned = checkGlb(cleanGlb(noted));
  assert.deepEqual([cleaned.triangles, cleaned.bounds, cleaned.text], [ok.triangles, ok.bounds, ['microfactory']]);
  // bytes after the end, and an STL with bytes attached to a triangle
  const longer = new Uint8Array(glb.length + 4); longer.set(glb);
  assert.throws(() => checkGlb(longer));
  const stl = new Uint8Array(readFileSync(join(ROOT, 'cell_fr3/meshes/adapter.collision.stl')));
  assert.ok(checkStl(stl).triangles > 10);
  const marked = stl.slice(); marked[84 + 48] = 7;
  assert.throws(() => checkStl(marked), /extra bytes/);
});

test('the viewer opens no browser dialogs: they do nothing in an artifact', () => {
  for (const f of readdirSync(join(ROOT, 'viewer')).filter(f => f.endsWith('.js'))) {
    const code = readFileSync(join(ROOT, 'viewer', f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l)).join('\n');
    assert.ok(!/(^|[^\w.])(prompt|confirm|alert)\(/.test(code), `viewer/${f} calls prompt(), confirm() or alert(): use viewer/dialogs.js`);
  }
});

