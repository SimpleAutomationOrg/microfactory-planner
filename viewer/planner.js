// The pure planning layer: commands → joint paths. No three.js, no DOM,
// no animation — importable under node for tests. The host (cell-host.js)
// animates what this module plans.
//
// Frames: table (z up, metres). A "pose" is a 4x4 row-major matrix or
// {xyz_m, rpy}. Joint paths are arrays of 6-vectors (radians).

import * as IK from './ik.js';

const d2r = d => d * Math.PI / 180;
const r2d = r => r * 180 / Math.PI;

export const JVMAX = [3.15, 3.15, 3.15, 3.2, 3.2, 3.2]; // FR3 URDF, rad/s
export const FULL_TIP_MPS = 1.0;
const MARGIN = 0.004;

const applyMat = (m, p) => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
  m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
  m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
];
const rotOnly = (m, v) => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
  m[8] * v[0] + m[9] * v[1] + m[10] * v[2],
];


// Min-area bounding rectangle of a point cloud's xy footprint: the LONG
// edge azimuth and the OUTLINE centre (rad / metres, table frame).
// Deliberately not statistics: centroids and principal components drift
// with interior feature density; the rectangle follows the outline, which
// is what physical centring and alignment mean.
export function footprintRect(pts, matrix) {
  const step = Math.max(1, Math.floor(pts.length / 600));
  const w = [];
  for (let i = 0; i < pts.length; i += step) w.push(applyMat(matrix, pts[i]));
  let best = null;
  for (let deg = 0; deg < 90; deg += 0.5) {
    const r = deg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of w) {
      const u = p[0] * c + p[1] * sn, v = -p[0] * sn + p[1] * c;
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const du = maxU - minU, dv = maxV - minV;
    const area = du * dv;
    if (!best || area < best.area) best = { area, r, c, sn, minU, maxU, minV, maxV, du, dv };
  }
  const u0 = (best.minU + best.maxU) / 2, v0 = (best.minV + best.maxV) / 2;
  let a = best.du >= best.dv ? best.r : best.r + Math.PI / 2;
  if (a > Math.PI / 2) a -= Math.PI;
  return {
    azimuth: a,
    cx: u0 * best.c - v0 * best.sn,
    cy: u0 * best.sn + v0 * best.c,
  };
}

export function footprintAzimuth(pts, matrix) {
  return footprintRect(pts, matrix).azimuth;
}

export class CollisionError extends Error {
  constructor(msg, hit) { super(msg); this.hit = hit; }
}

// Tools resting in the rack: every changer stand that holds a tool, except
// the one on the arm. Each is an obstacle (and a drawn item) at the
// stand's measured docked pose — the flange frame the tool is modelled in,
// so its mesh needs no further offset. Shaped like a fixture.
export function dockedTools(cellData, mountedId) {
  const out = [];
  for (const s of cellData.changer?.stands ?? []) {
    const t = s.tool_id && s.tool_id !== mountedId && (cellData.tools ?? []).find(x => x.id === s.tool_id);
    if (!t?.mesh) continue;
    out.push({ id: t.id, name: `${t.name} — in ${s.name}`, stand: s.name, mesh: t.mesh,
      // a tool that brings its own convex pieces stands in the rack as those pieces, exactly as on the arm
      ...(t.collision_pieces ? { collision_pieces: t.collision_pieces } : {}),
      collision_mesh: t.collision_mesh, collision_detail: t.collision_detail, pose_table: s.pose_table });
  }
  return out;
}

export function createPlanner(opts) {
  // opts: { cellData, mountMat, getToolId,
  //         mjWorld?: () => mjWorldOrNull   (exact backend, mj-world.js),
  //         collisionCheck?: () => boolean }
  //
  // Geometry authority: MuJoCo (`mjWorld`). Collision contacts, touch
  // probing, corridor heights and measurement points all derive from the
  // same model, the guard's ceiling included. Without a backend (startup,
  // or node tests that exercise pure kinematics) nothing is checked.
  const { cellData, mountMat } = opts;
  const invMount = IK.invRigid(mountMat);
  const checkOn = opts.collisionCheck ?? (() => true);

  // ---------- tool frame ----------
  // For a vacuum cup the TCP is the LIP frame from its gripper.json (origin lip
  // centre, z along lip normal — the rcup16 is bent ~25° off the flange
  // axis); other tools control their tip point.
  const toolTcp = () => {
    const t = cellData.tools.find(x => x.id === opts.getToolId());
    if (t?.vacuum?.lip_centre_flange_m && t.vacuum.lip_normal_flange)
      return IK.poseFacing(t.vacuum.lip_centre_flange_m, t.vacuum.lip_normal_flange);
    // a tool whose working axis is not the flange's (a syringe held at an angle): its tip, facing along that axis
    if (t?.tip_flange_m && t.tip_axis_flange) return IK.poseFacing(t.tip_flange_m, t.tip_axis_flange);
    return IK.translate(t?.tip_flange_m ?? [0, 0, 0]);
  };

  const asMat = p => Array.isArray(p) ? p : IK.fromXyzRpy(p.xyz_m, p.rpy);
  const tipToFlangeBase = tipMat =>
    IK.mul(invMount, IK.mul(asMat(tipMat), IK.invRigid(toolTcp())));
  const flangeToBase = m => IK.mul(invMount, asMat(m));
  const tipMatAt = q => IK.mul(mountMat, IK.mul(IK.fkFlange(q), toolTcp()));

  // ---------- collision ----------
  // Everything is the engine's: fixtures, parts, the table, the guard's
  // ceiling (a slab in the model — 'guard' in `ignore` lets a move through
  // it) and the arm against itself. Without the engine (startup, or a test
  // of pure kinematics) nothing is checked.
  // The arm against itself is the engine's business too: in the QUERY model
  // the arm's links, the flange stack and the tool meet each other
  // (mj-world.js), and configHitsMj reports such a contact as "the arm's
  // own …". Nothing is worked out by hand here. 'arm' in `ignore` switches
  // it off.

  // `margin`: how near counts (default: the planner's own 4 mm). An audit asks further out, to learn
  // the closest approach of things that never touch.
  function configHits(q, ignore, held = null, margin = MARGIN) {
    const mjw = opts.mjWorld?.();
    return mjw ? configHitsMj(mjw, q, ignore, held, margin) : [];
  }

  // exact contacts via MuJoCo: arm + tool capsules and the held part
  // (posed from the flange) against box-decomposed obstacles
  function configHitsMj(mjw, q, ignore, held, margin = MARGIN) {
    mjw.setArm(q);
    if (held?.rel) mjw.setPartPose(held.id, IK.mul(IK.mul(mountMat, IK.fkFlange(q)), held.rel));
    const found = [];
    for (const c of mjw.contacts(margin, held ? [held.id] : [])) {
      const aProbe = c.a.startsWith('arm:') || (held && c.a === held.id);
      const bProbe = c.b.startsWith('arm:') || (held && c.b === held.id);
      if (!aProbe && !bProbe) continue;             // world resting contact
      if (aProbe && bProbe) {
        // two parts of the arm (or its tool) against each other: the arm itself. (The held part against the arm is not asked.)
        if (c.a.startsWith('arm:') && c.b.startsWith('arm:') && !ignore.has('arm') && c.dist < margin) {
          const nm = x => (x === 'arm:flange' ? 'tool' : x.slice(4).replace('_link', ''));
          found.push({ point: c.pos, item: `the arm's own ${nm(c.a)}`, dist: c.dist, link: nm(c.b) });
        }
        continue;
      }
      const self = aProbe ? c.a : c.b;
      const other = aProbe ? c.b : c.a;
      if (ignore.has(other) || (other === 'guard ceiling' && ignore.has('guard'))) continue;
      if (c.dist >= margin) continue;
      const link = self === 'arm:flange' ? 'tool'
        : self.startsWith('arm:') ? self.slice(4) : `held ${self}`;
      found.push({ point: c.pos, item: other, dist: c.dist, link });
    }
    return found;
  }

  // first predicted contact along a joint path, or null.
  // held: { id, rel (flange→part Mat4), pts (part-local sample points) } | null
  function pathHit(path, ignoreIds, held = null, scene = null) {
    const mjw = opts.mjWorld?.();
    if (!mjw || !checkOn()) return null;
    const ignore = new Set(ignoreIds ?? []);
    if (held) ignore.add(held.id);
    if (mjw && scene) for (const sp of scene) mjw.setPartPose(sp.id, sp.mat);

    // contacts already present at the start may persist while departing —
    // only NEW contacts reject the move
    const preexisting = new Set(configHits(path[0], ignore, held).map(h => `${h.link}|${h.item}`));

    for (let leg = 0; leg + 1 < path.length; leg++) {
      const a = path[leg], b = path[leg + 1];
      const maxDelta = Math.max(...a.map((v, j) => Math.abs(b[j] - v)));
      const steps = Math.max(1, Math.ceil(r2d(maxDelta) / 3));
      for (let s = 0; s <= steps; s++) {
        const q = a.map((v, j) => v + (b[j] - v) * s / steps);
        for (const h of configHits(q, ignore, held)) {
          if (!preexisting.has(`${h.link}|${h.item}`)) return { ...h, q };
        }
      }
    }
    return null;
  }

  function assertClear(path, cmd, ignore, held, scene) {
    const hit = pathHit(path, ignore, held, scene);
    if (hit) {
      const p = hit.point.map(v => (v * 1000).toFixed(0)).join(', ');
      const hint = hit.item.startsWith('guard')
        ? 'keep the motion inside the envelope (or pass ignore:[\'guard\'])'
        : `route around it (transitTip) or pass ignore:['${hit.item}']`;
      throw new CollisionError(
        `${cmd}: collision predicted — ${hit.link} would hit ${hit.item} near (${p}) mm; ${hint}`, hit);
    }
  }

  // ---------- timing ----------
  // leg durations: tip distance at tipMps, never faster than the joints allow
  function legDurations(path, tipMps, jointDps = null) {
    const tips = path.map(q => IK.pos(tipMatAt(q)));
    const dur = [];
    for (let i = 1; i < path.length; i++) {
      let t = 0;
      for (let j = 0; j < 6; j++)
        t = Math.max(t, Math.abs(path[i][j] - path[i - 1][j]) / JVMAX[j]);
      const dTip = Math.hypot(...tips[i].map((v, k) => v - tips[i - 1][k]));
      t = Math.max(t, dTip / tipMps);
      if (jointDps)
        t = Math.max(t, r2d(Math.max(...path[i].map((v, j) => Math.abs(v - path[i - 1][j])))) / jointDps);
      dur.push(t);
    }
    // no move is over in less than 30 ms — the MOVE, not each of its legs: a straight move is hundreds of
    // quarter-millimetre legs, and a floor on each held every one of them to 8 mm/s whatever speed was asked
    const total = dur.reduce((x, y) => x + y, 0);
    if (total >= 0.03) return dur;
    return dur.map(d => (total > 0 ? d * 0.03 / total : 0.03 / dur.length));
  }

  // ---------- plans (pure: q0 in, path out; throw CollisionError) ----------
  function planJointMove(q0, targetDeg, { ignore, held, scene } = {}) {
    const path = [q0, targetDeg.map(d2r)];
    assertClear(path, 'moveJointsDeg', ignore, held, scene);
    return path;
  }

  function planFlange(q0, pose, { ignore, held, scene } = {}) {
    const path = [q0, IK.ikNear(flangeToBase(pose), q0)];
    assertClear(path, 'moveFlange', ignore, held, scene);
    return path;
  }

  // `straight`: the tip travels the straight line to the pose, its
  // orientation turning evenly on the way (a Cartesian move) — in waypoints
  // no further apart than 0.25 mm and 1 degree, each solved from the one
  // before. Without it the JOINTS go straight from here to there, and the
  // tip takes whatever curve that gives: fine in free space, not beside
  // something half a millimetre away, nor while the wrist turns about a
  // tool tip that must stay where it is.
  function planTip(q0, pose, { spin = 'free', straight = false, ignore, held, scene } = {}) {
    if (straight) {
      const from = tipMatAt(q0), to = asMat(pose);
      const qa = IK.quatFromMat(from), qb = IK.quatFromMat(to);
      const pa = IK.pos(from), pb = IK.pos(to);
      const dot = Math.min(1, Math.abs(qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3]));
      const n = Math.max(1, Math.min(400, Math.ceil(Math.max(Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]) / 0.00025, 2 * Math.acos(dot) / (Math.PI / 180)))));
      const path = [q0];
      for (let i = 1; i <= n; i++) {
        const f = i / n;
        const m = IK.matFromQuat(IK.slerp(qa, qb, f), [pa[0] + (pb[0] - pa[0]) * f, pa[1] + (pb[1] - pa[1]) * f, pa[2] + (pb[2] - pa[2]) * f]);
        path.push(IK.ikNear(IK.mul(invMount, m), path[path.length - 1], { freeSpin: false, tcp: toolTcp() }));
      }
      assertClear(path, 'moveTip', ignore, held, scene);
      return path;
    }
    const q = IK.ikNear(IK.mul(invMount, asMat(pose)), q0,
      { freeSpin: spin !== 'exact', tcp: toolTcp() });
    const path = [q0, q];
    assertClear(path, 'moveTip', ignore, held, scene);
    return path;
  }

  function linearPath(from, dxyz, waypoints) {
    const tip0 = tipMatAt(from);
    const path = [from];
    for (let i = 1; i <= waypoints; i++) {
      const f = i / waypoints;
      const t = [...tip0];
      t[3] += dxyz[0] * f; t[7] += dxyz[1] * f; t[11] += dxyz[2] * f;
      path.push(IK.ikNear(tipToFlangeBase(t), path[path.length - 1]));
    }
    return path;
  }

  function planTipBy(q0, dxyz, { waypoints = 6, ignore, held, scene } = {}) {
    const path = linearPath(q0, dxyz, waypoints);
    assertClear(path, 'moveTipBy', ignore, held, scene);
    return path;
  }

  // Contact-seeking move on MuJoCo contacts: advance the tip along `dir`
  // in small steps until the HELD PART (or the tool) makes FIRM contact,
  // then settle onto it. The semantics are unchanged from the sampled
  // era, now computed exactly:
  //  - directional: a contact counts only when its surface normal pushes
  //    against the motion (a supporting surface ahead, not a side wall)
  //  - interior: for a held part, contacts under its outline edges are
  //    ignored (a pocket rim never stops an insertion)
  //  - firm: >= firmContacts such contacts at once
  //  - settle: the measured remaining gap is closed to `rest` (1.5 mm)
  // Returns { path, dist, item }; item is null when maxDist ran out.
  function planUntilTouch(q0, dir, { maxDist = 0.12, minDist = 0, step = 0.002, touchTol = 0.005,
                                     firmContacts = 3, rest = 0.0015, edgeShrink = 0.006,
                                     ignore, held, scene } = {}) {
    const mjw = opts.mjWorld?.();
    const ig = new Set(ignore ?? []);
    if (held) ig.add(held.id);
    const n0 = Math.hypot(...dir) || 1;
    const u = dir.map(v => v / n0);
    if (mjw && scene) for (const sp of scene) mjw.setPartPose(sp.id, sp.mat);

    // interior-support test: a contact only counts as support when the
    // touched BOX's footprint overlaps the held part's interior footprint
    // (shrunk by edgeShrink). A pocket-rim wall is millimetres wide — its
    // overlap with the interior is ~zero — while a floor, a pile or a
    // case below overlaps broadly. Positions of box-box contact points
    // cannot be used for this: manifolds put them at overlap corners,
    // i.e. at the part's own edges. World-AABB approximation.
    const worldAABB = (mat, b) => {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z1 = -Infinity;
      const [cx, cy, cz] = b.center, [hx, hy, hz] = b.size.map(v => v / 2);
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const px = cx + sx * hx, py = cy + sy * hy, pz = cz + sz * hz;
        const wx = mat[0] * px + mat[1] * py + mat[2] * pz + mat[3];
        const wy = mat[4] * px + mat[5] * py + mat[6] * pz + mat[7];
        const wz = mat[8] * px + mat[9] * py + mat[10] * pz + mat[11];
        x0 = Math.min(x0, wx); x1 = Math.max(x1, wx);
        y0 = Math.min(y0, wy); y1 = Math.max(y1, wy); z1 = Math.max(z1, wz);
      }
      return { x0, x1, y0, y1, z1 };
    };
    const itemMat = id => {
      if (mjw.readPartPose && (cellData.parts ?? []).some(x => x.id === id))
        return mjw.readPartPose(id);
      const f = (cellData.fixtures ?? []).find(x => x.id === id)
        ?? dockedTools(cellData, opts.getToolId?.()).find(x => x.id === id);
      return f ? IK.fromXyzRpy(f.pose_table.xyz_m, f.pose_table.rpy) : null;
    };
    const supportsInterior = (other, pos, heldPose) => {
      if (!held || !heldPose) return true;             // tool touch: no filter
      const hb = mjw.getBoxes().get(held.id);
      const ob = mjw.getBoxes().get(other);
      const om = itemMat(other);
      if (!hb?.length || !ob?.length || !om) return true;
      // held interior rect (world AABB of all held boxes, shrunk)
      let H = null;
      for (const b of hb) {
        const a = worldAABB(heldPose, b);
        H = H ? { x0: Math.min(H.x0, a.x0), x1: Math.max(H.x1, a.x1), y0: Math.min(H.y0, a.y0), y1: Math.max(H.y1, a.y1) } : a;
      }
      // the rim that is ignored scales down with the part: 6 mm off each
      // edge of a 7 mm wide chip would leave no interior at all, and the
      // chip would be lowered through whatever lies below it
      const shrink = Math.min(edgeShrink, 0.25 * Math.min(H.x1 - H.x0, H.y1 - H.y0));
      H = { x0: H.x0 + shrink, x1: H.x1 - shrink, y0: H.y0 + shrink, y1: H.y1 - shrink };
      // ...and so does the overlap that counts as support: 100 mm², or a
      // third of the interior of a part that has less than that to offer
      const needArea = Math.min(1e-4, (H.x1 - H.x0) * (H.y1 - H.y0) / 3);
      // the touched box: the one whose AABB contains the contact point
      for (const b of ob) {
        const a = worldAABB(om, b);
        if (pos[0] < a.x0 - 3e-3 || pos[0] > a.x1 + 3e-3 ||
            pos[1] < a.y0 - 3e-3 || pos[1] > a.y1 + 3e-3 ||
            pos[2] > a.z1 + 6e-3) continue;
        const ox = Math.min(H.x1, a.x1) - Math.max(H.x0, a.x0);
        const oy = Math.min(H.y1, a.y1) - Math.max(H.y0, a.y0);
        if (ox > 0 && oy > 0 && ox * oy > needArea) return true;
      }
      return false;
    };

    const probeName = held ? held.id : 'arm:flange';
    const contactsAt = q => {
      if (!mjw) return [];
      mjw.setArm(q);
      let heldPose = null;
      if (held?.rel) {
        heldPose = IK.mul(IK.mul(mountMat, IK.fkFlange(q)), held.rel);
        mjw.setPartPose(held.id, heldPose);
      }
      const found = [];
      // a held part must see the OTHER PARTS below it too (a case already
      // in the pocket), not just fixtures — the default query model has
      // no part-against-part pairs
      for (const c of mjw.contacts(touchTol, held ? [held.id] : [], { partPairs: !!held })) {
        const aIs = c.a === probeName, bIs = c.b === probeName;
        if (!aIs && !bIs) continue;
        const other = aIs ? c.b : c.a;
        if (ig.has(other) || other.startsWith('arm:')) continue;
        // surface normal pushing AGAINST the motion = support ahead
        const nTo = aIs ? c.normalAB.map(v => -v) : c.normalAB; // toward the probe
        const along = -(nTo[0] * u[0] + nTo[1] * u[1] + nTo[2] * u[2]);
        if (along < 0.4) continue;
        // interior-support filter (see above)
        if (!supportsInterior(other, c.pos, heldPose)) continue;
        found.push({ gap: Math.max(0, c.dist), item: other });
      }
      return found;
    };

    const tip0 = tipMatAt(q0);
    const tipAt = d => {
      const t = [...tip0];
      t[3] += u[0] * d; t[7] += u[1] * d; t[11] += u[2] * d;
      return t;
    };
    const path = [q0];
    let dist = 0, touched = null;
    const steps = Math.max(1, Math.ceil(maxDist / step));
    for (let i = 1; i <= steps; i++) {
      const d = Math.min(i * step, maxDist);
      let q;
      try { q = IK.ikNear(tipToFlangeBase(tipAt(d)), path[path.length - 1]); }
      catch { break; }                    // reach limit — stop where we are
      const cs = d >= minDist ? contactsAt(q) : [];
      if (cs.length >= firmContacts) {
        // settle: close the measured gap to the supporting contacts
        const gap = Math.min(...cs.map(c => c.gap));
        const dSettle = d + Math.max(0, gap - rest);
        try { path.push(IK.ikNear(tipToFlangeBase(tipAt(dSettle)), q)); dist = dSettle; }
        catch { path.push(q); dist = d; }
        const byItem = {};
        for (const c of cs) byItem[c.item] = (byItem[c.item] ?? 0) + 1;
        touched = Object.entries(byItem).sort((a, b) => b[1] - a[1])[0][0];
        break;
      }
      path.push(q);
      dist = d;
    }
    return { path, dist, item: touched };
  }

  // Candidate-based transfer: direct line / corridor lift / safe lift —
  // each built, collision-checked, the fastest clean one returned.
  // Orientation slerps across lift+transfer and settles before descent.
  // spin 'free': waypoints are 5-DOF, the wrist moves minimally.
  // spin 'exact': every waypoint follows the slerp (which carries the
  // target yaw), so the re-spin blends into the travel, never playing as
  // a second move at the destination.
  function planTransit(q0, pose, { speed = FULL_TIP_MPS, clearance = 0.10, ignore, spin = 'free', held, scene } = {}) {
    const target = asMat(pose);
    const tip0 = tipMatAt(q0);
    const qa = IK.quatFromMat(tip0), qb = IK.quatFromMat(target);
    const p0 = [tip0[3], tip0[7], tip0[11]], p1 = [target[3], target[7], target[11]];

    const lerp3 = (a, b, n, z) => {
      const out = [];
      for (let i = 1; i <= n; i++) out.push([
        a[0] + (b[0] - a[0]) * i / n,
        a[1] + (b[1] - a[1]) * i / n,
        z ?? a[2] + (b[2] - a[2]) * i / n,
      ]);
      return out;
    };

    // Tip orientation at fraction t of the reorientation. The SHORT arc is
    // the default; the long arc turns the other way round (the same end
    // pose, 360 degrees minus the short angle).
    const orientAt = (t, long) => {
      if (!long) return IK.slerp(qa, qb, t);
      let d = qa[0] * qb[0] + qa[1] * qb[1] + qa[2] * qb[2] + qa[3] * qb[3];
      const e = d < 0 ? qb : qb.map(v => -v);          // the far representation
      d = -Math.abs(d);
      const th = Math.acos(Math.max(-1, d));
      if (Math.sin(th) < 1e-6) return IK.slerp(qa, qb, t);
      const wa = Math.sin((1 - t) * th) / Math.sin(th), wb = Math.sin(t * th) / Math.sin(th);
      return qa.map((v, i) => wa * v + wb * e[i]);
    };
    const buildArc = (pts, settle, long) => {
      const path = [q0];
      pts.forEach((p, i) => {
        const m = IK.matFromQuat(orientAt(Math.min(1, (i + 1) / settle), long), p);
        const free = spin !== 'exact';
        try { path.push(IK.ikNear(IK.mul(invMount, m), path[path.length - 1], { freeSpin: free, tcp: toolTcp() })); }
        catch (e) { if (i === pts.length - 1) throw e; } // only the last point is mandatory
      });
      return path;
    };
    // wrist winding: how far J6 turns in total, and whether it ever turns back
    const wind = path => {
      let travel = 0, dir = 0, back = false;
      for (let i = 1; i < path.length; i++) {
        const d = path[i][5] - path[i - 1][5];
        travel += Math.abs(d);
        if (Math.abs(d) < 0.02) continue;
        if (dir && Math.sign(d) !== dir) back = true;
        dir = Math.sign(d);
      }
      return { travel, back };
    };
    const buildVia = (pts, settle = pts.length) => {
      const short = buildArc(pts, settle, false);
      if (spin !== 'exact') return short;
      // The shortest turn of the TIP is not always reachable by the WRIST:
      // when it would carry J6 past its limit, the joint winds toward the
      // limit and then spins all the way back at the end. If that happens,
      // turn the tip the long way round instead — one steady J6 sweep.
      const ws = wind(short);
      if (!ws.back) return short;
      try {
        const long = buildArc(pts, settle, true), wl = wind(long);
        if (!wl.back || wl.travel < ws.travel) return long;
      } catch { /* long arc unreachable: keep the short one */ }
      return short;
    };

    const viaPts = h => {
      const hz = Math.max(h, p0[2], p1[2]);
      const pts = [];
      if (p0[2] < hz - 1e-6) pts.push(...lerp3(p0, [p0[0], p0[1], hz], 3));
      const liftN = pts.length;
      pts.push(...lerp3([p0[0], p0[1], hz], [p1[0], p1[1], hz], 8, hz));
      const settle = pts.length;              // orientation final before descent
      if (p1[2] < hz - 1e-6) pts.push(...lerp3([p1[0], p1[1], hz], p1, 3));
      return { pts, settle: settle || liftN || 1 };
    };

    const ignoreSet = new Set([...(ignore ?? []), ...(held ? [held.id] : [])]);
    const mjw = opts.mjWorld?.();
    const hCorr = (mjw ? mjw.corridorMaxZ(p0, p1, 0.15, ignoreSet) : 0.25) + clearance;
    const hAll = (mjw ? mjw.maxZAll() : 0.35) + clearance;
    const candidates = [
      { name: 'direct', make: () => buildVia(lerp3(p0, p1, 8)) },
      { name: `corridor z=${Math.round(hCorr * 1000)}`, make: () => { const v = viaPts(hCorr); return buildVia(v.pts, v.settle); } },
    ];
    if (hAll > hCorr + 0.01)
      candidates.push({ name: `safe z=${Math.round(hAll * 1000)}`, make: () => { const v = viaPts(hAll); return buildVia(v.pts, v.settle); } });

    const durOf = path => legDurations(path, speed).reduce((a, b) => a + b, 0);
    const built = [];
    for (const c of candidates) {
      try { const path = c.make(); built.push({ name: c.name, path, est: durOf(path) }); }
      catch { /* shape unreachable (IK) — drop it */ }
    }
    if (!built.length) throw new Error('transitTip: no reachable path shape (IK failed for every candidate)');
    built.sort((x, y) => x.est - y.est);

    const rejected = [];
    let lastHit = null;
    for (const b of built) {
      lastHit = pathHit(b.path, ignore, held, scene);
      if (!lastHit) return { ...b, candidates: built.length, rejected };
      rejected.push({ name: b.name, item: lastHit.item, link: lastHit.link });
    }
    const pp = lastHit.point.map(v => (v * 1000).toFixed(0)).join(', ');
    // every route that was tried, and what stopped it: one of them is usually the one to clear
    const tried = rejected.map(r => `${r.name}: ${r.link} would hit ${r.item}`).join('; ');
    throw new CollisionError(
      `transitTip: all ${built.length} candidates collide — last: ${lastHit.link} would hit ${lastHit.item} near (${pp}) mm (tried — ${tried})`,
      lastHit);
  }

  // ---------- pose policies ----------
  const leanAzimuth = pose => {
    const fl = IK.mul(asMat(pose), IK.invRigid(toolTcp()));
    const zf = IK.axis(fl, 2);
    return Math.atan2(-zf[1], -zf[0]);   // where the TOP of the tool tips toward
  };

  const withLean = (pose, dir) => {
    const want = Math.atan2(dir[1], dir[0]);
    let best = 0, bestD = Infinity;
    for (let i = 0; i < 180; i++) {
      const phi = -Math.PI + i * Math.PI / 90;
      const az = leanAzimuth(IK.mul(asMat(pose), IK.rotZ(phi)));
      const d = Math.abs(Math.atan2(Math.sin(az - want), Math.cos(az - want)));
      if (d < bestD) { bestD = d; best = phi; }
    }
    return IK.mul(asMat(pose), IK.rotZ(best));
  };

  // The pose re-spun about its tool axis so that the FLANGE stands as
  // upright as it can (its axis as near straight down as the pose allows).
  // For a tool held at an angle this is what makes a leaning approach
  // comfortable: the tool's own angle is spent against the lean, so a
  // needle 45 degrees over leaves the wrist only 20 degrees off vertical
  // instead of 70. Honor the result with spin:'exact'. (A pose whose tool
  // axis is vertical has no best spin — every one leans the same; use
  // withLean there to say which way.)
  const withFlangeUpright = pose => {
    const P = asMat(pose), tcp = toolTcp();
    // the flange's z axis in the TIP frame, then its table-z as the spin phi goes round:
    //   z(phi) = cos(phi) A + sin(phi) B + const   — lowest where the flange points most down
    const a = [IK.axis(tcp, 0)[2], IK.axis(tcp, 1)[2]];
    const px = IK.axis(P, 0)[2], py = IK.axis(P, 1)[2];
    const A = a[0] * px + a[1] * py, B = a[0] * py - a[1] * px;
    if (Math.hypot(A, B) < 1e-9) return P;
    return IK.mul(P, IK.rotZ(Math.atan2(-B, -A)));
  };

  const camAxes = (() => {
    const cam = (cellData.cameras ?? []).find(c => c.parent === 'flange');
    if (!cam) return null;
    const R = IK.fromXyzRpy([0, 0, 0], cam.pose.rpy);
    return { x: IK.axis(R, 0), y: IK.axis(R, 1) }; // image-right, image-down
  })();

  // re-spin a pose so the wrist CAMERA sits parallel to the breadboard:
  // image-right horizontal (level horizon), image looking down. preferLean
  // breaks the 180° tie toward the collision-safe lean side.
  const withCameraLevel = (pose, preferLean = null) => {
    if (!camAxes) return asMat(pose);
    let best = null;
    for (let i = 0; i < 180; i++) {
      const phi = -Math.PI + i * Math.PI / 90;
      const cand = IK.mul(asMat(pose), IK.rotZ(phi));
      const fl = IK.mul(cand, IK.invRigid(toolTcp()));
      const xw = rotOnly(fl, camAxes.x), yw = rotOnly(fl, camAxes.y);
      let score = Math.abs(xw[2]);
      if (yw[2] > 0) score += 0.5;
      if (preferLean) {
        const az = leanAzimuth(cand);
        const want = Math.atan2(preferLean[1], preferLean[0]);
        score += 0.1 * Math.abs(Math.atan2(Math.sin(az - want), Math.cos(az - want))) / Math.PI;
      }
      if (!best || score < best.score) best = { score, cand };
    }
    return best.cand;
  };

  // Suction-grasp pose: cup face PARALLEL to the part surface, lip at
  // `standoff` along the face's outward normal. Default spin levels the
  // wrist camera; an explicit `lean` direction overrides that policy.
  const suctionGrasp = (item, standoff, face = '-z', lean = null) => {
    const sign = face[0] === '-' ? -1 : 1;
    const idx = { x: 0, y: 1, z: 2 }[face[1]];
    const n = IK.axis(item.matrix, idx).map(v => v * sign);
    const p = IK.pos(item.matrix);
    // stand off from the MEASURED face plane, not from the origin: CAD
    // origins sit behind the surface (the case's by ~5 mm), which once
    // made a "2 mm" approach a 7 mm air gap that the vacuum seat then
    // closed as a visible jump
    let faceOff = 0;
    const pts = opts.mjWorld?.()?.probePoints?.(item.id);
    if (pts?.length) {
      let m = -Infinity;
      for (const lp of pts) {
        const w = applyMat(item.matrix, lp);
        const d = (w[0] - p[0]) * n[0] + (w[1] - p[1]) * n[1] + (w[2] - p[2]) * n[2];
        if (d > m) m = d;
      }
      if (Number.isFinite(m)) faceOff = m;  // the origin may sit on EITHER side of the face
    }
    const pose = IK.poseFacing(p.map((v, i) => v + n[i] * (faceOff + standoff)), n.map(v => -v));
    if (lean) return withLean(pose, lean);
    const safeSide = Math.hypot(n[0], n[1]) > 0.1 ? [-n[0], -n[1]] : null;
    return withCameraLevel(pose, safeSide);
  };

  // The EXPOSED part of a stack: among the parts still near the stack,
  // the frontmost along their own outward face normal (the one a cup can
  // reach without touching the others). Pure: matrices in, item out.
  // Selecting by position, never by id, is what lets a step be re-run.
  const exposedOnStack = (parts, stackMatrix, { radius = 0.12, face = 2, sign = -1 } = {}) => {
    const sp = IK.pos(stackMatrix);
    const near = parts.filter(p => {
      const q = IK.pos(p.matrix);
      return Math.hypot(q[0] - sp[0], q[1] - sp[1], q[2] - sp[2]) < radius;
    });
    if (!near.length) return null;
    const ahead = (p, n) => { const q = IK.pos(p.matrix); return q[0] * n[0] + q[1] * n[1]; };
    return near.reduce((a, b) => {
      const n = IK.axis(a.matrix, face).map(v => v * sign);    // outward normal
      return ahead(a, n) > ahead(b, n) ? a : b;
    });
  };

  // How far the wrist (J6) must turn to hold the tip at `pose` exactly,
  // starting from joints q0 — Infinity when the pose is unreachable. For
  // choosing between poses that are equally good for the step (a
  // rectangle fits its pocket at two yaws 180 degrees apart).
  // A pose reached the way the arm would go there: first turned at the
  // base to face it, then the tip brought to the place with the spin left
  // free, then the spin taken up — the same posture (elbow, wrist) as now,
  // not whatever a single solve from far away happens to fall into.
  // Throws when it cannot be reached like that (a joint limit in the way).
  const reachSame = (q0, pose) => {
    const target = IK.mul(invMount, asMat(pose)), tcp = toolTcp();
    const here = IK.pos(IK.mul(IK.fkFlange(q0), tcp)), there = IK.pos(target);
    const seed = [...q0];
    if (Math.hypot(there[0], there[1]) > 0.05 && Math.hypot(here[0], here[1]) > 0.05) {
      let turn = Math.atan2(there[1], there[0]) - Math.atan2(here[1], here[0]);
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      seed[0] = Math.min(IK.CHAIN[0].lim[1], Math.max(IK.CHAIN[0].lim[0], q0[0] + turn));
    }
    const free = IK.ikNear(target, seed, { freeSpin: true, tcp });
    return IK.ikNear(target, free, { freeSpin: false, tcp });
  };
  const wristTurn = (q0, pose) => {
    try {
      const q = reachSame(q0, pose);
      // how far the last joint has to turn — and a posture that changed (elbow or wrist flipped) counts as far
      const flipped = Math.sign(q[2]) !== Math.sign(q0[2]) || Math.sign(q[4]) !== Math.sign(q0[4]);
      return Math.abs(q[5] - q0[5]) + (flipped ? 10 : 0);
    } catch { return Infinity; }
  };

  return {
    exposedOnStack, wristTurn,
    toolTcp, tipMatAt, asMat,
    pathHit, assertClear,
    legDurations,
    planJointMove, planFlange, planTip, planTipBy, planTransit, planUntilTouch,
    suctionGrasp, withLean, withFlangeUpright, withCameraLevel, leanAzimuth,
    configHits,
  };
}
