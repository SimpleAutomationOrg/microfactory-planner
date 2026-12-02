// Reading and writing the meshes a gripper or an item is drawn and collided
// from: a GLB of parts (positions, normals, indices, a base colour each) and
// the collision STL of the same triangles. Shared by the scripts that put a
// tool together from parts (cup-tool.mjs, changer-tool.mjs).
import { readFileSync, writeFileSync } from 'node:fs';

// ---- GLB in and out (positions, normals, indices, base colour) ----
export function readGlb(path) {
  const b = readFileSync(path), jl = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + jl).toString()), bin = b.subarray(20 + jl + 8);
  const acc = i => {
    const a = json.accessors[i], v = json.bufferViews[a.bufferView];
    const off = bin.byteOffset + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const n = a.count * (a.type === 'VEC3' ? 3 : 1);
    const T = a.componentType === 5126 ? Float32Array : a.componentType === 5125 ? Uint32Array : Uint16Array;
    return new T(bin.buffer.slice(off, off + n * T.BYTES_PER_ELEMENT));
  };
  return json.meshes.flatMap(m => m.primitives).map(p => ({
    pos: Float32Array.from(acc(p.attributes.POSITION)),
    nrm: Float32Array.from(acc(p.attributes.NORMAL)),
    idx: Uint32Array.from(acc(p.indices)),
    color: json.materials[p.material].pbrMetallicRoughness.baseColorFactor,
  }));
}
export function writeGlb(path, prims, name, generator = 'microfactory') {
  const chunks = [], views = [], accessors = [], materials = [], primitives = [];
  let offset = 0;
  const view = (arr, target) => {
    const b = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
    views.push({ buffer: 0, byteOffset: offset, byteLength: b.length, target });
    chunks.push(b); offset += b.length;
    return views.length - 1;
  };
  for (const p of prims) {
    const lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
    for (let i = 0; i < p.pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p.pos[i + k]); hi[k] = Math.max(hi[k], p.pos[i + k]); }
    const ai = accessors.push({ bufferView: view(p.idx, 34963), componentType: 5125, count: p.idx.length, type: 'SCALAR' }) - 1;
    const ap = accessors.push({ bufferView: view(p.pos, 34962), componentType: 5126, count: p.pos.length / 3, type: 'VEC3', min: lo, max: hi }) - 1;
    const an = accessors.push({ bufferView: view(p.nrm, 34962), componentType: 5126, count: p.nrm.length / 3, type: 'VEC3' }) - 1;
    const mi = materials.push({ name: `cad_${materials.length}`, doubleSided: false, pbrMetallicRoughness: { baseColorFactor: p.color, roughnessFactor: 0.6, metallicFactor: 0.1 } }) - 1;
    primitives.push({ attributes: { POSITION: ap, NORMAL: an }, indices: ai, material: mi, mode: 4 });
  }
  const bin = Buffer.concat(chunks);
  const json = { asset: { version: '2.0', generator }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }], materials, meshes: [{ primitives }], buffers: [{ byteLength: bin.length }], bufferViews: views, accessors };
  const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - b.length % 4) % 4, fill)]);
  const jb = pad(Buffer.from(JSON.stringify(json)), 0x20), bb = pad(bin, 0);
  const head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
  head.writeUInt32LE(0x46546C67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + jb.length + 8 + bb.length, 8);
  jh.writeUInt32LE(jb.length, 0); jh.writeUInt32LE(0x4E4F534A, 4);
  bh.writeUInt32LE(bb.length, 0); bh.writeUInt32LE(0x004E4942, 4);
  writeFileSync(path, Buffer.concat([head, jh, jb, bh, bb]));
}
export function writeStl(path, prims) {
  const nTri = prims.reduce((t, p) => t + p.idx.length / 3, 0);
  const stl = Buffer.alloc(84 + nTri * 50);
  stl.writeUInt32LE(nTri, 80);
  let o = 84;
  for (const { pos, idx } of prims) for (let t = 0; t < idx.length / 3; t++, o += 50) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const u = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]];
    const v = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1;
    for (let k = 0; k < 3; k++) stl.writeFloatLE(n[k] / l, o + k * 4);
    [a, b, c].forEach((p, j) => { for (let k = 0; k < 3; k++) stl.writeFloatLE(pos[p + k], o + 12 + j * 12 + k * 4); });
  }
  writeFileSync(path, stl);
}
