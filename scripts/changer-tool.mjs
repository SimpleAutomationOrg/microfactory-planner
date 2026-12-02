#!/usr/bin/env node
// Build a TOOL (an interchangeable gripper) from its own CAD and the tool
// changer of an existing tool:
//
//   node scripts/changer-tool.mjs <tool.step> <reference gripper folder> <new gripper folder>
//   node scripts/changer-tool.mjs applications/<app>/print/my_tool.step \
//        cell_fr3/kit/grippers/rcup16_p0 applications/<app>/grippers/my_tool_p0
//
//   -> <new>/<id>.glb, <new>/<id>.collision.stl
//
//   --with-body   keep the reference's printed BODY too (the piece that begins where the changer's half
//                 ends: on a cup tool the flatted body with its pockets and the angled neck, without the
//                 fitting and the cup on it) — for a tool that is that gripper ADAPTED: something else
//                 mounted on its neck. The tool's own parts may then begin anywhere below the changer.
//
// Every tool hangs on the same bought part: the changer's TOOL HALF, the
// round block with the spring contacts that the arm's half locks onto. It
// is not modelled again for each tool, and not drawn as a plain block: it
// is taken, as it is, from the mesh of a tool that already has it — the
// part of the reference's body that lies above where a tool's own body
// begins. Everything below that comes from the tool's STEP (modelled in
// the flange frame, millimetres), through scripts/step-to-mesh.mjs. A part
// of the tool may stand BESIDE the changer's half, never inside it.
//
// Where the changer's half ends is MEASURED on the reference, not assumed:
// its body falls into connected pieces, and the half is the pieces that end
// at the plane where the largest of them (the round block) ends.
import { mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb, writeGlb, writeStl } from './glb-io.mjs';

const argv = process.argv.slice(2);
const withBody = argv.includes('--with-body');
const [stepPath, refDir, outDir] = argv.filter(a => a !== '--with-body');
if (!stepPath || !refDir || !outDir) {
  console.error('usage: changer-tool.mjs <tool.step> <reference gripper folder> <new gripper folder> [--with-body]');
  process.exit(1);
}
const refId = basename(refDir.replace(/\/$/, '')), outId = basename(outDir.replace(/\/$/, ''));
const refGlb = join(refDir, `${refId}.glb`), out = join(outDir, outId);
if (!existsSync(refGlb)) { console.error(`${refGlb}: no such mesh`); process.exit(1); }

// ---- the reference's body, in connected pieces ----
const refPrims = readGlb(refGlb);
// the body is the part that reaches nearest the flange
const zMin = p => { let z = 1e9; for (let i = 2; i < p.pos.length; i += 3) z = Math.min(z, p.pos[i]); return z; };
const body = refPrims.reduce((a, b) => (zMin(b) < zMin(a) ? b : a));
// vertices at the same place are one vertex; triangles that share one are one piece
const key = i => `${Math.round(body.pos[i * 3] * 1e5)},${Math.round(body.pos[i * 3 + 1] * 1e5)},${Math.round(body.pos[i * 3 + 2] * 1e5)}`;
const welded = new Map(), of = new Uint32Array(body.pos.length / 3);
for (let i = 0; i < of.length; i++) { const k = key(i); if (!welded.has(k)) welded.set(k, welded.size); of[i] = welded.get(k); }
const parent = Uint32Array.from({ length: welded.size }, (_, i) => i);
const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
for (let t = 0; t < body.idx.length; t += 3) {
  const a = find(of[body.idx[t]]);
  parent[find(of[body.idx[t + 1]])] = a; parent[find(of[body.idx[t + 2]])] = a;
}
const pieces = new Map();       // root -> { tris, z0, z1 }
for (let t = 0; t < body.idx.length; t += 3) {
  const r = find(of[body.idx[t]]);
  let p = pieces.get(r); if (!p) pieces.set(r, p = { tris: [], z0: 1e9, z1: -1e9 });
  p.tris.push(t);
  for (let k = 0; k < 3; k++) { const z = body.pos[body.idx[t + k] * 3 + 2]; p.z0 = Math.min(p.z0, z); p.z1 = Math.max(p.z1, z); }
}
// the round block: the piece with the most triangles among those that start within 6 mm of the body's near end
const near = zMin(body);
const block = [...pieces.values()].filter(p => p.z0 < near + 0.006).sort((a, b) => b.tris.length - a.tris.length)[0];
const zEnd = block.z1;
const half = [...pieces.values()].filter(p => p.z1 <= zEnd + 1e-4);
// the reference's printed body: the largest piece that begins at that plane
const printed = withBody ? [...pieces.values()].filter(p => Math.abs(p.z0 - zEnd) < 2e-4).sort((a, b) => b.tris.length - a.tris.length)[0] : null;
if (withBody && !printed) { console.error(`${refId}: no body begins where its changer half ends (z ${(zEnd * 1000).toFixed(1)} mm)`); process.exit(1); }
if (printed) half.push(printed);
const idx = new Uint32Array(half.reduce((n, p) => n + p.tris.length * 3, 0));
let o = 0;
for (const p of half) for (const t of p.tris) { idx[o++] = body.idx[t]; idx[o++] = body.idx[t + 1]; idx[o++] = body.idx[t + 2]; }
const changer = { pos: body.pos, nrm: body.nrm, idx, color: body.color };

// ---- the tool's own parts, from its print file ----
const tmp = mkdtempSync(join(tmpdir(), 'tool-'));
execFileSync('node', [join(dirname(fileURLToPath(import.meta.url)), 'step-to-mesh.mjs'), stepPath, '--all', join(tmp, 'tool')], { stdio: ['ignore', 'ignore', 'inherit'] });
const own = readGlb(join(tmp, 'tool.glb'));
rmSync(tmp, { recursive: true });
let top = 1e9;
for (const p of own) top = Math.min(top, zMin(p));
// nothing of the tool may be INSIDE the changer's half (a part may stand beside it: a syringe's top, a hose)
if (!withBody) {
  const box = [1e9, -1e9, 1e9, -1e9];
  for (const i of new Set(idx)) { const x = changer.pos[i * 3], y = changer.pos[i * 3 + 1]; box[0] = Math.min(box[0], x); box[1] = Math.max(box[1], x); box[2] = Math.min(box[2], y); box[3] = Math.max(box[3], y); }
  let worst = null;
  for (const p of own) for (let i = 0; i < p.pos.length; i += 3) {
    const [x, y, z] = [p.pos[i], p.pos[i + 1], p.pos[i + 2]];
    if (z < zEnd - 2e-4 && x > box[0] && x < box[1] && y > box[2] && y < box[3] && (!worst || z < worst[2])) worst = [x, y, z];
  }
  if (worst) { console.error(`the tool's own parts reach z ${(worst[2] * 1000).toFixed(2)} mm at (${(worst[0] * 1000).toFixed(1)}, ${(worst[1] * 1000).toFixed(1)}) mm, inside the changer's tool half (it ends at ${(zEnd * 1000).toFixed(2)} mm): model the tool from there down, or beside it`); process.exit(1); }
}

mkdirSync(outDir, { recursive: true });
writeGlb(`${out}.glb`, [changer, ...own], outId, 'microfactory changer-tool');
writeStl(`${out}.collision.stl`, [changer, ...own]);
console.log(`${outId}: the changer's tool half${printed ? ` and the printed body (to z ${(printed.z1 * 1000).toFixed(1)} mm)` : ''} from ${refId} (${half.length} pieces, ${idx.length / 3} triangles, z ${(near * 1000).toFixed(1)}..${(zEnd * 1000).toFixed(1)} mm) + ${own.length} parts of ${basename(stepPath)} (from z ${(top * 1000).toFixed(1)} mm) -> ${out}.glb, ${out}.collision.stl`);
