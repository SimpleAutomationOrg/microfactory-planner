#!/usr/bin/env node
// Keep only the OUTSIDE of a tool or a part: what can be seen of it from
// around it. Everything inside — a drive, gears, a board, the far side of
// a housing's wall — is taken out of the meshes, so the cell can be given
// to others without giving away how the thing is built.
//
//   node scripts/outer-shell.mjs <folder>/<name>.glb [<folder>/<name>.collision.stl] [--dry]
//
//   <name>.glb             the picture: every triangle that cannot be seen from
//                          outside is removed (colours and parts are kept)
//   <name>.collision.stl   the physics: a connected piece none of which can be
//                          seen is removed; a piece that shows anywhere is kept
//                          WHOLE, so the convex pieces MuJoCo collides stay the
//                          same shapes
//
// Both files are rewritten in place (--dry: only says what would go).
//
// How "seen" is decided: the mesh is drawn with three.js from some fifteen
// hundred directions all round it, in the headless browser the pictures are
// taken with (scripts/shot.mjs), and a triangle is seen when it owns a pixel
// of one of those pictures, or a point of it is the nearest thing along one
// of those directions (a triangle smaller than a pixel owns none). What
// shows through an opening — a bore, a slot — is seen, and stays: a face
// behind a slot that is taken out leaves a hole to look through.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb, writeGlb } from './glb-io.mjs';
import { parseBinaryStl, splitComponents } from '../viewer/stl.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const dry = args.includes('--dry');
const files = args.filter(a => !a.startsWith('--'));
if (!files.length || files.some(f => !/\.(glb|stl)$/.test(f) || !existsSync(f))) {
  console.error('usage: outer-shell.mjs <name>.glb [<name>.collision.stl] [--dry]');
  process.exit(1);
}

// ---- the browser (as scripts/real-page.mjs starts it; drawn in software, which is exact) ----
const { chromium } = await import('playwright-core');
const exe = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && existsSync(p));
const browser = await chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}),
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const page = await browser.newPage();
await page.route('http://shell.local/**', route => {
  const url = route.request().url();
  if (url.endsWith('/three.js')) return route.fulfill({ contentType: 'text/javascript', body: readFileSync(join(ROOT, 'node_modules/three/build/three.module.js')) });
  return route.fulfill({ contentType: 'text/html', body: '<!doctype html><canvas id="c"></canvas>' });
});
await page.goto('http://shell.local/');

// which triangles of a soup (9 numbers each, metres) are seen from outside
async function seen(soup) {
  const flags = await page.evaluate(async ({ soup, DIRS, RES }) => {
    const THREE = await import('http://shell.local/three.js');
    const pos = Float32Array.from(soup), nTri = pos.length / 9;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    // each triangle's number (from 1) as a colour, the same at its three corners
    const tri = new Uint8Array(nTri * 9);
    for (let t = 0; t < nTri; t++) for (let c = 0; c < 3; c++) tri.set([(t + 1) & 255, ((t + 1) >> 8) & 255, ((t + 1) >> 16) & 255], t * 9 + c * 3);
    geo.setAttribute('tri', new THREE.BufferAttribute(tri, 3, true));
    geo.computeBoundingSphere();
    const { center, radius } = geo.boundingSphere;
    // depth, packed into the four bytes of a pixel
    const mat = new THREE.ShaderMaterial({ side: THREE.DoubleSide,
      vertexShader: 'void main(){ gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `void main(){ float d = gl_FragCoord.z; vec4 e = fract(d * vec4(1.0, 255.0, 65025.0, 16581375.0));
        e -= e.yzww * vec4(1.0/255.0, 1.0/255.0, 1.0/255.0, 0.0); gl_FragColor = e; }` });
    const scene = new THREE.Scene(); scene.add(new THREE.Mesh(geo, mat));
    const idMat = new THREE.ShaderMaterial({ side: THREE.DoubleSide,
      vertexShader: 'attribute vec3 tri; flat varying vec3 vTri; void main(){ vTri = tri; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'flat varying vec3 vTri; void main(){ gl_FragColor = vec4(vTri, 1.0); }' });
    const idScene = new THREE.Scene(); idScene.add(new THREE.Mesh(geo, idMat));
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById('c'), antialias: false });
    renderer.setClearColor(0xffffff, 1);
    const target = new THREE.WebGLRenderTarget(RES, RES, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const cam = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0.01 * radius, 4 * radius);
    const px = new Uint8Array(RES * RES * 4), depth = new Float32Array(RES * RES);
    // the points of each triangle that are looked for: its middle, and one near each corner
    const pts = new Float32Array(nTri * 12);
    for (let t = 0; t < nTri; t++) {
      const a = t * 9, c = [0, 1, 2].map(k => (pos[a + k] + pos[a + 3 + k] + pos[a + 6 + k]) / 3);
      pts.set(c, t * 12);
      for (let v = 0; v < 3; v++) for (let k = 0; k < 3; k++) pts[t * 12 + 3 + v * 3 + k] = c[k] + 0.7 * (pos[a + v * 3 + k] - c[k]);
    }
    const flags = new Uint8Array(nTri);
    const eps = 0.00008 / (cam.far - cam.near);          // 0.08 mm, about one pixel of the picture
    const golden = Math.PI * (3 - Math.sqrt(5)), v = new THREE.Vector3();
    // the directions: a spiral round the sphere, and the 26 along the axes and their diagonals
    const dirs = [];
    for (let d = 0; d < DIRS; d++) { const y = 1 - 2 * (d + 0.5) / DIRS, r = Math.sqrt(1 - y * y), th = golden * d; dirs.push([r * Math.cos(th), y, r * Math.sin(th)]); }
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) if (x || y || z) { const l = Math.hypot(x, y, z); dirs.push([x / l, y / l, z / l]); }
    for (const [dx, y, dz] of dirs) {
      cam.position.set(center.x + 2 * radius * dx, center.y + 2 * radius * y, center.z + 2 * radius * dz);
      cam.up.set(0, Math.abs(y) > 0.9 ? 0 : 1, Math.abs(y) > 0.9 ? 1 : 0);
      cam.lookAt(center); cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      // the triangle that owns each pixel
      renderer.setRenderTarget(target); renderer.setClearColor(0x000000, 1); renderer.render(idScene, cam);
      renderer.readRenderTargetPixels(target, 0, 0, RES, RES, px);
      for (let i = 0; i < RES * RES * 4; i += 4) { const t = px[i] | (px[i + 1] << 8) | (px[i + 2] << 16); if (t) flags[t - 1] = 1; }
      renderer.setClearColor(0xffffff, 1); renderer.render(scene, cam);
      renderer.readRenderTargetPixels(target, 0, 0, RES, RES, px);
      for (let i = 0; i < RES * RES; i++) depth[i] = px[i * 4] / 255 + px[i * 4 + 1] / 65025 + px[i * 4 + 2] / 16581375 + px[i * 4 + 3] / 4228250625;
      for (let t = 0; t < nTri; t++) {
        if (flags[t]) continue;
        for (let s = 0; s < 4; s++) {
          v.set(pts[t * 12 + s * 3], pts[t * 12 + s * 3 + 1], pts[t * 12 + s * 3 + 2]).project(cam);
          const x = Math.floor((v.x * 0.5 + 0.5) * RES), yy = Math.floor((v.y * 0.5 + 0.5) * RES);
          if (x < 0 || yy < 0 || x >= RES || yy >= RES) continue;
          if (v.z * 0.5 + 0.5 <= depth[yy * RES + x] + eps) { flags[t] = 1; break; }
        }
      }
    }
    return Array.from(flags);
  }, { soup: Array.from(soup), DIRS: 1500, RES: 2048 });
  return Uint8Array.from(flags);
}

for (const file of files) {
  if (file.endsWith('.glb')) {
    const prims = readGlb(file);
    // one soup of all the parts, so that each hides the others
    const soup = new Float32Array(prims.reduce((n, p) => n + p.idx.length * 3, 0));
    let o = 0;
    for (const p of prims) for (const i of p.idx) { soup.set(p.pos.subarray(i * 3, i * 3 + 3), o); o += 3; }
    const flags = await seen(soup);
    let t0 = 0, before = 0, after = 0;
    const out = prims.map(p => {
      const n = p.idx.length / 3, keep = [];
      for (let t = 0; t < n; t++) if (flags[t0 + t]) keep.push(t);
      t0 += n; before += n; after += keep.length;
      // the vertices that are still used, renumbered
      const map = new Map(), pos = [], nrm = [], idx = new Uint32Array(keep.length * 3);
      keep.forEach((t, j) => { for (let k = 0; k < 3; k++) {
        const i = p.idx[t * 3 + k];
        if (!map.has(i)) { map.set(i, pos.length / 3); pos.push(...p.pos.subarray(i * 3, i * 3 + 3)); nrm.push(...p.nrm.subarray(i * 3, i * 3 + 3)); }
        idx[j * 3 + k] = map.get(i);
      } });
      return { pos: Float32Array.from(pos), nrm: Float32Array.from(nrm), idx, color: p.color };
    }).filter(p => p.idx.length);
    console.log(`${file}: ${before} triangles, ${after} seen from outside, ${before - after} inside${dry ? ' (would be removed)' : ' removed'}`);
    if (!dry) writeGlb(file, out, JSON.parse(readFileSync(file).subarray(20, 20 + readFileSync(file).readUInt32LE(12)).toString()).nodes?.[0]?.name);
  } else {
    const b = readFileSync(file);
    const pieces = splitComponents(parseBinaryStl(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    const soup = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of pieces) { soup.set(p, o); o += p.length; }
    const flags = await seen(soup);
    let t0 = 0;
    const kept = pieces.filter(p => { const n = p.length / 9; let any = false; for (let t = 0; t < n && !any; t++) any = !!flags[t0 + t]; t0 += n; return any; });
    const nTri = kept.reduce((n, p) => n + p.length / 9, 0);
    console.log(`${file}: ${pieces.length} connected pieces, ${kept.length} show from outside, ${pieces.length - kept.length} inside${dry ? ' (would be removed)' : ' removed'}; ${soup.length / 9} -> ${nTri} triangles`);
    if (!dry) {
      const stl = Buffer.alloc(84 + nTri * 50);
      stl.writeUInt32LE(nTri, 80);
      let w = 84;
      for (const p of kept) for (let t = 0; t < p.length / 9; t++, w += 50) {
        const a = t * 9, u = [p[a + 3] - p[a], p[a + 4] - p[a + 1], p[a + 5] - p[a + 2]], q = [p[a + 6] - p[a], p[a + 7] - p[a + 1], p[a + 8] - p[a + 2]];
        const n = [u[1] * q[2] - u[2] * q[1], u[2] * q[0] - u[0] * q[2], u[0] * q[1] - u[1] * q[0]], l = Math.hypot(...n) || 1;
        for (let k = 0; k < 3; k++) stl.writeFloatLE(n[k] / l, w + k * 4);
        for (let k = 0; k < 9; k++) stl.writeFloatLE(p[a + k], w + 12 + k * 4);
      }
      writeFileSync(file, stl);
    }
  }
}
await browser.close();
