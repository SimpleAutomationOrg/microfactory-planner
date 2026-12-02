#!/usr/bin/env node
// Build a suction-cup TOOL (an interchangeable gripper) from a cup's print
// file and the body of an existing cup tool:
//
//   node scripts/cup-tool.mjs <cup.step> <reference gripper folder> <new gripper folder>
//   node scripts/cup-tool.mjs applications/demo-application/print/DP40_suction_cup.step \
//        applications/demo-application/grippers/rcup16_p0 applications/demo-application/grippers/bigcup_p0
//
//   -> <new>/<id>.glb, <new>/<id>.collision.stl   and, printed, the tool's lip
//      frame for its gripper.json
//
// A cup tool's mesh has two parts: the BODY (the changer's tool half and the
// bent arm with its nozzle) and the CUP on the nozzle. The body is taken
// unchanged from the reference tool; the cup comes from the STEP, through
// scripts/step-to-mesh.mjs, so it is the printed geometry.
//
// How the cup sits is measured, not assumed:
//  - the cup's axis is the STEP's z; its LIP is the wide open end and its
//    mount the other end (both found from the profile);
//  - the nozzle axis is the reference tool's lip normal, through its lip
//    centre (`vacuum.lip_*` in the reference's gripper.json);
//  - the cup's mount face is seated on the nozzle's end face — the body's
//    furthest point along that axis — coaxial with it.
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlb, writeGlb, writeStl } from './glb-io.mjs';

const [stepPath, refDir, outDir] = process.argv.slice(2);
if (!stepPath || !refDir || !outDir) {
  console.error('usage: cup-tool.mjs <cup.step> <reference gripper folder> <new gripper folder>');
  process.exit(1);
}

// ---- the reference tool: its body, and the nozzle axis it carries ----
const refId = basename(refDir.replace(/\/$/, '')), outId = basename(outDir.replace(/\/$/, ''));
const refBase = join(refDir, refId), out = join(outDir, outId);
const ref = JSON.parse(readFileSync(join(refDir, 'gripper.json')));
if (!ref?.vacuum?.lip_centre_flange_m) { console.error(`${refId} is not a cup gripper (no vacuum.lip_centre_flange_m in its gripper.json)`); process.exit(1); }
mkdirSync(outDir, { recursive: true });
const refPrims = readGlb(`${refBase}.glb`);
if (refPrims.length !== 2) { console.error(`${refBase}.glb: expected two parts (body, cup), found ${refPrims.length}`); process.exit(1); }
const body = refPrims[0];
const c0 = ref.vacuum.lip_centre_flange_m;
const nl = Math.hypot(...ref.vacuum.lip_normal_flange), n = ref.vacuum.lip_normal_flange.map(v => v / nl);
// the nozzle's end face: the body's furthest reach along the axis, within the nozzle's own radius
let tEnd = -1e9;
for (let i = 0; i < body.pos.length; i += 3) {
  const d = [body.pos[i] - c0[0], body.pos[i + 1] - c0[1], body.pos[i + 2] - c0[2]];
  const t = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
  const r = Math.hypot(d[0] - t * n[0], d[1] - t * n[1], d[2] - t * n[2]);
  if (r < 0.008 && t > tEnd) tEnd = t;
}
const E = c0.map((v, k) => v + tEnd * n[k]);     // centre of the nozzle's end face

// ---- the cup, from its print file ----
const tmp = mkdtempSync(join(tmpdir(), 'cup-'));
execFileSync('node', [join(dirname(fileURLToPath(import.meta.url)), 'step-to-mesh.mjs'), stepPath, '--all', join(tmp, 'cup'), '--color', '0.92,0.92,0.9'], { stdio: ['ignore', 'ignore', 'inherit'] });
const cupPrims = readGlb(join(tmp, 'cup.glb'));
rmSync(tmp, { recursive: true });
// profile along z: the lip is the end with the larger radius
let z0 = 1e9, z1 = -1e9;
for (const p of cupPrims) for (let i = 2; i < p.pos.length; i += 3) { z0 = Math.min(z0, p.pos[i]); z1 = Math.max(z1, p.pos[i]); }
const ring = z => { let lo = 1e9, hi = 0; for (const p of cupPrims) for (let i = 0; i < p.pos.length; i += 3) if (Math.abs(p.pos[i + 2] - z) < 2e-4) { const r = Math.hypot(p.pos[i], p.pos[i + 1]); lo = Math.min(lo, r); hi = Math.max(hi, r); } return { lo, hi }; };
const lipAtLow = ring(z0).hi > ring(z1).hi;
const zLip = lipAtLow ? z0 : z1, zMount = lipAtLow ? z1 : z0, height = z1 - z0;
const lip = ring(zLip);
// off-axis check: the cup must be modelled on its own axis
let cx = 0, cy = 0, cn = 0;
for (const p of cupPrims) for (let i = 0; i < p.pos.length; i += 3) if (Math.abs(p.pos[i + 2] - zLip) < 2e-4) { cx += p.pos[i]; cy += p.pos[i + 1]; cn++; }
if (Math.hypot(cx / cn, cy / cn) > 2e-4) { console.error(`the cup's lip is ${(Math.hypot(cx / cn, cy / cn) * 1000).toFixed(2)} mm off the STEP's z axis — model it on its axis`); process.exit(1); }

// cup frame -> flange frame: mount face on E, axis along n, lip outward.
// (u, v, n) right-handed; when the lip is at low z the cup is turned over,
// which a half turn about u does (y and z both change sign)
const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
let u = [a[1] * n[2] - a[2] * n[1], a[2] * n[0] - a[0] * n[2], a[0] * n[1] - a[1] * n[0]];
const ul = Math.hypot(...u); u = u.map(x => x / ul);
const v = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
const sgn = lipAtLow ? -1 : 1;
const place = (p, isPoint) => {
  const o = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = sgn * p[i + 1], z = sgn * (p[i + 2] - (isPoint ? zMount : 0));
    for (let k = 0; k < 3; k++) o[i + k] = (isPoint ? E[k] : 0) + x * u[k] + y * v[k] + z * n[k];
  }
  return o;
};
const cup = cupPrims.map(p => ({ pos: place(p.pos, true), nrm: place(p.nrm, false), idx: p.idx, color: p.color }));

writeGlb(`${out}.glb`, [body, ...cup], basename(out), 'microfactory cup-tool');
writeStl(`${out}.collision.stl`, [body, ...cup]);
const r6 = x => +x.toFixed(6);
const lipCentre = E.map((x, k) => r6(x + height * n[k]));
console.log(JSON.stringify({
  cup: `${(lip.hi * 2000).toFixed(1)} mm lip, ${(height * 1000).toFixed(1)} mm tall`,
  seated_on: `${refId} nozzle end, ${(-tEnd * 1000).toFixed(2)} mm behind that tool's lip plane`,
  vacuum: { cup_radius_m: r6(lip.hi), lip_centre_flange_m: lipCentre, lip_normal_flange: n.map(r6), lip_inner_radius_m: r6(lip.lo) },
}, null, 1));
