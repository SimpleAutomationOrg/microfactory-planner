// The shapes of the moving side (arm links, flange stack, tools) for the
// physics engine, taken from their meshes. Uses three.js matrices.

import * as THREE from 'three';

// The object's REAL shape for the physics engine: its meshes cut into their
// connected pieces, each given as the points of that piece (in the object's
// own frame). MuJoCo wraps every piece in its convex hull — exact for a
// convex piece (a barrel, a finger, a block), a filled-in shape for a
// hollow one. Far closer than one capsule round the whole object.
//  - a piece too small to matter (under 4 mm across) is left out;
//  - a piece that is flat or a line is given a little thickness (a hull
//    needs volume);
//  - past MAX pieces the smallest are gathered into one.
export function hullPieces(obj, { max = 24, minSize = 0.004 } = {}) {
  const pieces = [];
  const v = new THREE.Vector3();
  obj.traverse(o => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const rel = new THREE.Matrix4();
    let n = o;
    while (n && n !== obj) { n.updateMatrix(); rel.premultiply(n.matrix); n = n.parent; }
    const pos = o.geometry.attributes.position, idx = o.geometry.index;
    // weld the vertices by position (a mesh carries one per face corner), then join the triangles that share them
    const key = new Map(), pts = [], of = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(rel);
      const k = `${Math.round(v.x * 1e5)},${Math.round(v.y * 1e5)},${Math.round(v.z * 1e5)}`;
      let id = key.get(k);
      if (id === undefined) { id = pts.length; key.set(k, id); pts.push([v.x, v.y, v.z]); }
      of[i] = id;
    }
    const parent = Int32Array.from(pts, (_, i) => i);
    const find = a => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    const tri = idx ? idx.count : pos.count;
    for (let t = 0; t + 2 < tri; t += 3) {
      const a = find(of[idx ? idx.getX(t) : t]), b = find(of[idx ? idx.getX(t + 1) : t + 1]), c = find(of[idx ? idx.getX(t + 2) : t + 2]);
      parent[b] = a; parent[find(c)] = a;
    }
    const groups = new Map();
    for (let i = 0; i < pts.length; i++) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(pts[i]); }
    for (const g of groups.values()) pieces.push(g);
  });
  const bounds = g => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of g) for (let k = 0; k < 3; k++) { if (p[k] < lo[k]) lo[k] = p[k]; if (p[k] > hi[k]) hi[k] = p[k]; }
    return { lo, hi, size: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) };
  };
  let kept = pieces.map(g => ({ g, b: bounds(g) })).filter(x => x.b.size >= minSize).sort((x, y) => y.b.size - x.b.size);
  if (kept.length > max) kept = [...kept.slice(0, max - 1), { g: kept.slice(max - 1).flatMap(x => x.g) }];
  return kept.map(({ g }) => {
    const b = bounds(g);
    // a hull needs volume: a flat or thin piece is given half a millimetre
    const thin = [0, 1, 2].filter(k => b.hi[k] - b.lo[k] < 5e-4);
    let out = g;
    if (thin.length || g.length < 4) {
      out = [];
      for (const p of g) for (const s of [-1, 1]) { const q = [...p]; for (const k of (thin.length ? thin : [0, 1, 2])) q[k] += s * 2.5e-4; out.push(q); }
    }
    // thin the points out: only the hull counts, and a hull is cheap to build from a few hundred points.
    // A grid as fine as keeps it under 300 — 0.25 mm for a small piece, a millimetre or two for an arm link.
    for (let grid = 0.00025; out.length > 300 && grid < 0.01; grid *= 2) {
      const seen = new Set(), few = [];
      for (const p of g.length === out.length ? g : out) { const k = `${Math.round(p[0] / grid)},${Math.round(p[1] / grid)},${Math.round(p[2] / grid)}`; if (!seen.has(k)) { seen.add(k); few.push(p); } }
      out = few;
    }
    return out.map(p => p.map(c => +c.toFixed(6)));
  });
}

// The shape of a moving thing (an arm link, a flange-stack item, a tool) for
// the physics engine: { pieces } — see hullPieces. Null for an object with
// no mesh.
export function shapeFromObject(obj) {
  const pieces = hullPieces(obj);
  return pieces.length ? { pieces } : null;
}
