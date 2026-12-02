// The in-page cell host: executes steps against the three.js scene.
// Planning (commands → joint paths, collision checking, pose policies)
// lives in planner.js, which is pure and tested under node; this file only
// animates planned paths, keeps run state, and moves scene objects.

import * as IK from './ik.js';
import { createPlanner, FULL_TIP_MPS, CollisionError, footprintAzimuth, footprintRect } from './planner.js';
import { makeRealNotes, realLine } from './real-notes.js';

const d2r = d => d * Math.PI / 180;
const r2d = r => r * 180 / Math.PI;

export function createHost(opts) {
  // opts: { cellData, spins, flangeGroup, worldGroup, partNodes, mountMat,
  //         getToolId, onLog, onJoints, getMjWorld, onCollision,
  //         onReal(note | null) — the method the running command names for the real robot, null when it ends (real-notes.js) }
  const { cellData, spins, flangeGroup, worldGroup, partNodes, mountMat } = opts;

  const st = {
    speed: 1,
    paused: false,
    stepping: false,
    aborted: false,
    motion: null,
    timer: null,
    held: null,
    partAnim: null,      // { node, traj, t, resolve } — settle playback
    io: {},
    events: [],
    busy: false,
    collisionCheck: true,
    current: null,       // label of the command being animated
    currentSince: 0,
  };

  const planner = createPlanner({
    cellData, mountMat,
    getToolId: opts.getToolId,
    mjWorld: () => opts.getMjWorld?.() ?? null,
    collisionCheck: () => st.collisionCheck,
  });

  const log = m => opts.onLog?.(m);
  const logCmd = m => { st.current = m; st.currentSince = performance.now(); log(m); };
  const emit = (cmd, args) => st.events.push({ t: Date.now(), cmd, args });
  // the method the real robot would use, where a step names one: a
  // command's `real` option. It is SHOWN while that command runs and no
  // longer (onReal(note), then onReal(null)); the run's report lists each
  // different note once (real-notes.js)
  const realNotes = makeRealNotes({ tell: n => log(`  ⚑ ${realLine(n)}`), show: n => opts.onReal?.(n) });
  const real = (note, at) => { realNotes.begin(note, at); };

  const jointsRad = () => spins.map(s => s.rotation.z);
  const setJointsRad = q => {
    q.forEach((v, i) => spins[i].rotation.z = v);
    opts.onJoints?.(q.map(r2d));
  };

  // held part info for the planner's collision check
  function heldInfo() {
    if (!st.held) return null;
    const n = partNodes.get(st.held);
    n.updateMatrix();
    const e = n.matrix.elements; // column-major → row-major
    return {
      id: st.held,
      rel: [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14], 0, 0, 0, 1],
    };
  }

  // current part poses for the exact backend (parts move between runs)
  function sceneInfo() {
    const out = [];
    for (const it of cellData.parts ?? []) {
      const node = partNodes.get(it.id);
      if (node) out.push({ id: it.id, mat: liveMatrix(node) });
    }
    return out;
  }

  // report a CollisionError's hit into the scene, then rethrow
  function reportCollision(e) {
    if (e instanceof CollisionError && e.hit)
      opts.onCollision?.(e.hit.point, e.hit.item, e.hit.link);
    throw e;
  }

  // A pose the arm cannot take says WHERE it was asked to go: the solver
  // only knows that it found no joints ("no convergence"), which leaves the
  // step's author to work the target out again. `pose` is the tip pose that
  // was asked for (table frame). The solver's own words stay in front.
  function withTarget(e, cmd, pose) {
    if (!(e instanceof Error) || !/^ik: no convergence|no reachable path shape/.test(e.message) || !Array.isArray(pose) || pose.length < 12) return e;
    const mm = v => (v * 1000).toFixed(0);
    const p = IK.pos(pose), z = IK.axis(pose, 2), base = IK.pos(mountMat);
    const away = Math.hypot(p[0] - base[0], p[1] - base[1]);
    // the tool's own axis points where the tip approaches: down onto a part lying on the table
    const how = z[2] > 0.3 ? 'pointing UP — from below, where the arm cannot come from (a suction grasp names the part\'s face: \'+z\' is its top)'
      : z[2] > -0.3 ? 'pointing sideways' : 'pointing down';
    e.message += ` — ${cmd} asked the tool tip to x ${mm(p[0])} y ${mm(p[1])} z ${mm(p[2])} mm (table frame), ${how}; that is ${mm(away)} mm out from the arm's base and ${mm(Math.abs(p[2] - base[2]))} mm ${p[2] < base[2] ? 'below' : 'above'} it. Too far, too close under the base, or turned a way the wrist cannot hold there.`;
    return e;
  }

  // ---------- animation ----------
  function checkRun(cmd) {
    if (st.aborted) throw new Error('aborted');
    if (st.busy) throw new Error(`${cmd}: another command is still running`);
  }

  // onProgress(u): called as the move goes, u from 0 to 1 (a fill that grows with it)
  // What every motion of a run cost: for judging a run as a whole — how long it takes at 1x, how far the
  // tip travels, how far the joints turn (scripts/motion.mjs). One line per motion command and per wait.
  st.motions = [];
  function noteMotion(path, legDur) {
    const tips = path.map(q => IK.pos(planner.tipMatAt(q)));
    let tip = 0, joints = 0, fastest = 0;
    for (let i = 1; i < path.length; i++) {
      tip += Math.hypot(tips[i][0] - tips[i - 1][0], tips[i][1] - tips[i - 1][1], tips[i][2] - tips[i - 1][2]);
      for (let j = 0; j < 6; j++) {
        const d = Math.abs(r2d(path[i][j] - path[i - 1][j]));
        joints += d;
        if (legDur[i - 1] > 1e-6) fastest = Math.max(fastest, d / legDur[i - 1]);
      }
    }
    st.motions.push({ cmd: (st.current ?? '').split(' ')[0], seconds: legDur.reduce((a, b) => a + b, 0), tip_m: tip, joints_deg: joints, fastest_dps: fastest,
      from: tips[0], to: tips[tips.length - 1] });
  }
  function animate(path, tipMps, jointDps = null, onProgress = null) {
    return new Promise((resolve, reject) => {
      const legDur = planner.legDurations(path, tipMps, jointDps);
      noteMotion(path, legDur);
      st.motion = { path, legDur, leg: 0, t: 0, resolve, reject, onProgress, total: legDur.reduce((a, b) => a + b, 0), done: 0 };
      st.busy = true;
    });
  }

  const smooth = x => x * x * (3 - 2 * x);

  function finishCommand() {
    st.busy = false;
    if (st.current) {
      const dur = (performance.now() - st.currentSince) / 1000;
      log(`  ⏱ ${st.current.split(' ')[0]} took ${dur.toFixed(1)} s`);
      st.current = null;
    }
    if (st.stepping) { st.stepping = false; st.paused = true; }
  }

  function update(dt) {
    if (st.paused) return;
    const step = dt * st.speed;
    if (st.motion) {
      const m = st.motion;
      m.t += step;
      while (m.leg < m.legDur.length && m.t >= m.legDur[m.leg]) {
        m.t -= m.legDur[m.leg];
        m.done += m.legDur[m.leg];
        m.leg++;
      }
      if (m.leg >= m.legDur.length) {
        setJointsRad(m.path[m.path.length - 1]);
        m.onProgress?.(1);
        st.motion = null;
        finishCommand();
        m.resolve();
      } else {
        const a = m.path[m.leg], b = m.path[m.leg + 1];
        const f = smooth(Math.min(1, m.t / m.legDur[m.leg]));
        setJointsRad(a.map((v, i) => v + (b[i] - v) * f));
        m.onProgress?.(m.total > 0 ? Math.min(1, (m.done + m.t) / m.total) : 1);
      }
    } else if (st.partAnim) {
      const a = st.partAnim;
      a.t += step;
      let i = a.traj.findIndex(k => k.t > a.t);
      if (i === -1) {
        const m = a.traj[a.traj.length - 1].mat;
        applyMatToNode(a.node, m);
        st.partAnim = null;
        finishCommand();
        a.resolve();
      } else {
        i = Math.max(1, i);
        const k0 = a.traj[i - 1], k1 = a.traj[i];
        const f = (a.t - k0.t) / Math.max(1e-9, k1.t - k0.t);
        // positions lerp; orientation snaps per sample (60 Hz: invisible)
        const m = f < 0.5 ? k0.mat : k1.mat;
        a.node.position.set(
          k0.mat[3] + (k1.mat[3] - k0.mat[3]) * f,
          k0.mat[7] + (k1.mat[7] - k0.mat[7]) * f,
          k0.mat[11] + (k1.mat[11] - k0.mat[11]) * f);
        const q = IK.quatFromMat(m);
        a.node.quaternion.set(q[1], q[2], q[3], q[0]);
      }
    } else if (st.timer) {
      st.timer.left_s -= step;
      st.timer.onProgress?.(st.timer.all_s > 0 ? Math.min(1, Math.max(0, 1 - st.timer.left_s / st.timer.all_s)) : 1);
      if (st.timer.left_s <= 0) {
        const t = st.timer;
        st.timer = null;
        finishCommand();
        t.resolve();
      }
    }
  }

  function abort() {
    st.aborted = true;
    st.current = null;
    st.paused = false;
    const err = new Error('aborted');
    if (st.motion) { const m = st.motion; st.motion = null; st.busy = false; m.reject(err); }
    if (st.timer) { const t = st.timer; st.timer = null; st.busy = false; t.reject(err); }
    if (st.partAnim) { const a = st.partAnim; st.partAnim = null; st.busy = false; a.reject?.(err) ?? a.resolve(); }
  }

  // ---------- fills: material that ARRIVES during a run (epoxy, glue, solder paste) ----------
  // A part whose item says `fills: { from_z_m, to_z_m }` (its own frame) is
  // not there when the cell opens: it has no collision mesh, nothing can
  // grasp it. A move or a wait with `fill: { part, to }` makes it rise from
  // its underside as the command goes — level 0 nothing, 1 all of it. The
  // flow itself is not simulated; what is worth seeing is that it is there.
  const fillParts = new Map((cellData.parts ?? []).filter(p => p.fills).map(p => [p.id, p]));
  st.fills = {};
  // A fill that is IN a part (epoxy in a connector) names it — `rides` in
  // its placement — and goes wherever that part goes: its node hangs on the
  // part's node, at the place the two layout poses give.
  const laid = it => IK.fromXyzRpy(it.pose_table.xyz_m, it.pose_table.rpy);
  const carrierOf = it => (it.rides ? (cellData.parts ?? []).find(p => p.id === it.rides) : null);
  function applyFill(id, level) {
    const it = fillParts.get(id), node = partNodes.get(id);
    const f = Math.min(1, Math.max(0, level));
    st.fills[id] = f;
    if (!node) return;
    const carrier = carrierOf(it), cnode = carrier && partNodes.get(carrier.id);
    if (it.rides && !cnode) throw new Error(`'${id}' rides on '${it.rides}', which is not a part here`);
    if (cnode && node.parent !== cnode) cnode.add(node);
    const base = cnode ? IK.mul(IK.invRigid(laid(carrier)), laid(it)) : laid(it);
    { const q = IK.quatFromMat(base); node.quaternion.set(q[1], q[2], q[3], q[0]); }
    const s = Math.max(f, 1e-3), z0 = it.fills.from_z_m ?? 0;
    // scaled along its own z about its underside, which stays where it is
    const up = IK.axis(base, 2), k = z0 * (1 - s);
    node.position.set(base[3] + up[0] * k, base[7] + up[1] * k, base[11] + up[2] * k);
    node.scale.set(1, 1, s);
    node.visible = f > 0;
    node.updateMatrix();
  }
  const resetFills = () => { for (const id of fillParts.keys()) applyFill(id, 0); };
  resetFills();
  // the `fill` option of a command -> what to do as it progresses
  function filling(fill, at) {
    if (!fill) return null;
    if (!fillParts.has(fill.part)) throw new Error(`${at}: fill names '${fill.part}', which is not a part that fills (its item needs \`fills\`)`);
    if (!(fill.to >= 0 && fill.to <= 1)) throw new Error(`${at}: fill.to is a level from 0 to 1`);
    const from = fill.from ?? st.fills[fill.part] ?? 0;
    return u => applyFill(fill.part, from + (fill.to - from) * u);
  }

  function applyMatToNode(node, m) {
    node.position.set(m[3], m[7], m[11]);
    const q = IK.quatFromMat(m);
    node.quaternion.set(q[1], q[2], q[3], q[0]);
    node.updateMatrix();
  }

  // ---------- the API steps see ----------
  /** @type {import('./cell').CellAPI} */
  const api = {
    joints: () => jointsRad().map(r2d),
    held: () => st.held,

    // the held part's frame in the TIP (cup) frame — what placement needs
    // to align the PART, not the cup, with a pocket. Null when empty.
    heldInTip: () => {
      if (!st.held) return null;
      const node = partNodes.get(st.held);
      node.updateMatrix();
      const e = node.matrix.elements; // flange frame, column-major
      const inFlange = [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14], 0, 0, 0, 1];
      return IK.mul(IK.invRigid(planner.toolTcp()), inFlange);
    },

    // the held part's footprint centre (xy centroid) and lowest point,
    // in the table frame, were the cup at `cupPose`. Centre PLACEMENTS on
    // this, not on the tip: the cup grips the part wherever the grasp
    // touched, which is not the part's centre.
    heldFootprintCenter: (cupPose) => {
      if (!st.held) return null;
      const pts = probePts(st.held);
      if (!pts?.length) return null;
      const pm = IK.mul(cupPose, api.heldInTip());
      let zMin = Infinity;
      for (const pt of pts) {
        const z = pm[8] * pt[0] + pm[9] * pt[1] + pm[10] * pt[2] + pm[11];
        if (z < zMin) zMin = z;
      }
      // outline centre, not centroid — interior features bias density
      const rect = footprintRect(pts, pm);
      return { x: rect.cx, y: rect.cy, z_min: zMin };
    },

    // azimuth of the held part's LONG footprint axis in the table frame,
    // were the cup at `cupPose` — measured from the part's collision
    // samples, not from its frame labels. Null when empty.
    heldFootprintAzimuth: (cupPose) => {
      if (!st.held) return null;
      const pts = probePts(st.held);
      if (!pts?.length) return null;
      const rel = api.heldInTip();
      return footprintAzimuth(pts, IK.mul(cupPose, rel));
    },

    // The cup pose that hangs the HELD PART square to, and centred over,
    // a target's top opening, `height` above its rim. Everything the
    // placement rules ask for, in one place:
    //  - yaw: the part's measured long footprint axis onto the target's
    //    measured long axis (frame labels are arbitrary per CAD part)
    //  - which of the two 180-degree yaws (a rectangle fits both ways): the
    //    one the wrist reaches with less turning from where the arm is now
    //  - xy: the part's footprint centre over the target's top centre (the
    //    cup grips the part wherever the grasp touched, not at its centre)
    heldPoseOver: (target, height) => {
      if (!st.held) throw new Error('heldPoseOver: nothing is held');
      const c = target.topCenter, axis = target.topLongAxis;
      const top = [c[0], c[1], c[2] + height];
      // poseZDown's yaw spins about the DOWNWARD axis: +yaw turns the held
      // part NEGATIVE in table azimuth
      const partAz = api.heldFootprintAzimuth(IK.poseZDown(top, 0));
      const yaw = partAz === null ? axis : partAz - axis;
      const a = IK.poseZDown(top, yaw), b = IK.poseZDown(top, yaw + Math.PI);
      const q = jointsRad();
      const pose = [...(planner.wristTurn(q, b) < planner.wristTurn(q, a) ? b : a)];
      const fp = api.heldFootprintCenter(pose);
      if (fp) { pose[3] += c[0] - fp.x; pose[7] += c[1] - fp.y; }   // a shift keeps the spin
      return pose;
    },

    // of poses that serve the step equally (a symmetric gripper may take a
    // part either way round), the one the wrist reaches with least turning
    easiest(poses) {
      const q = jointsRad();
      let best = 0, least = Infinity;
      poses.forEach((p, i) => { const t = planner.wristTurn(q, p); if (t < least) { least = t; best = i; } });
      if (!Number.isFinite(least)) throw new Error('easiest: none of the poses can be reached from here');
      return best;
    },

    // ---- changing tools: the arm does it, at the tool's stand ----
    // The stand's dock is where the FLANGE is with the tool standing in it
    // (layout.json, tool_rack). A step brings the flange there (ctx.stand)
    // and then lets the tool go, or takes it: the changer's lock is the
    // robot's `changer-unlock` output, the step's to switch.
    async putTool({ real: rn } = {}) {
      checkRun('putTool');
      real(rn, 'putTool');
      const id = opts.getToolId?.(), bare = cellData.changer?.bare_tool_id;
      if (!id || id === bare) throw new Error('putTool: there is no tool on the arm');
      if (st.held) throw new Error(`putTool: the tool still holds ${st.held}`);
      const stand = standFor(id);
      const off = offDock(stand);
      if (off) throw new Error(`putTool: the flange is not at ${stand.name}'s dock (${off}) — bring it there first: ctx.stand('${id}')`);
      if (!opts.mountTool) throw new Error('putTool: this cell cannot change tools');
      await opts.mountTool(bare);
      emit('put_tool', { tool: id });
      log(`putTool ${id} → ${stand.name}`);
    },
    async takeTool(id, { real: rn } = {}) {
      checkRun('takeTool');
      real(rn, 'takeTool');
      const now = opts.getToolId?.(), bare = cellData.changer?.bare_tool_id;
      if (now && now !== bare) throw new Error(`takeTool: the arm still carries ${now} — put it in its stand first (putTool)`);
      const stand = standFor(id);
      const off = offDock(stand);
      if (off) throw new Error(`takeTool: the flange is not at ${stand.name}'s dock (${off}) — bring it there first: ctx.stand('${id}')`);
      if (!opts.mountTool) throw new Error('takeTool: this cell cannot change tools');
      await opts.mountTool(id);
      emit('take_tool', { tool: id });
      log(`takeTool ${id} ← ${stand.name}`);
    },

    async moveJointsDeg(targetDeg, { speedDps = 180, ignore, real: rn, fill } = {}) {
      checkRun('moveJointsDeg');
      real(rn, 'moveJointsDeg');
      emit('move_joints_deg', { target: targetDeg });
      logCmd(`moveJointsDeg [${targetDeg.map(v => v.toFixed(1)).join(', ')}]`);
      try {
        const path = planner.planJointMove(jointsRad(), targetDeg, { ignore, held: heldInfo(), scene: sceneInfo() });
        await animate(path, FULL_TIP_MPS, speedDps, filling(fill, 'moveJointsDeg'));
      } catch (e) { reportCollision(e); }
    },

    async moveFlange(pose, { speed = FULL_TIP_MPS, ignore, real: rn, fill } = {}) {
      checkRun('moveFlange');
      real(rn, 'moveFlange');
      emit('move_flange', { pose });
      try {
        const path = planner.planFlange(jointsRad(), pose, { ignore, held: heldInfo(), scene: sceneInfo() });
        logCmd(`moveFlange → [${path[1].map(v => r2d(v).toFixed(1)).join(', ')}]`);
        await animate(path, speed, null, filling(fill, 'moveFlange'));
      } catch (e) { reportCollision(e); }
    },

    async moveTip(pose, { speed = FULL_TIP_MPS, ignore, spin = 'free', straight = false, real: rn, fill } = {}) {
      checkRun('moveTip');
      real(rn, 'moveTip');
      emit('move_tip', { pose });
      try {
        const path = planner.planTip(jointsRad(), pose, { spin, straight, ignore, held: heldInfo(), scene: sceneInfo() });
        st.lastPath = path;        // for whoever checks a move point by point (an application's clearance check)
        logCmd(`moveTip → [${path[path.length - 1].map(v => r2d(v).toFixed(1)).join(', ')}]${straight ? ` · straight, ${path.length - 1} points` : ''}`);
        await animate(path, speed, null, filling(fill, 'moveTip'));
      } catch (e) { reportCollision(withTarget(e, 'moveTip', pose)); }
    },

    async moveTipBy(d, { speed = FULL_TIP_MPS, waypoints = 6, ignore, real: rn, fill } = {}) {
      checkRun('moveTipBy');
      real(rn, 'moveTipBy');
      emit('move_tip_by', { d });
      logCmd(`moveTipBy [${d.map(v => (v * 1000).toFixed(0)).join(', ')}] mm`);
      try {
        const path = planner.planTipBy(jointsRad(), d, { waypoints, ignore, held: heldInfo(), scene: sceneInfo() });
        await animate(path, speed, null, filling(fill, 'moveTipBy'));
      } catch (e) {
        // where the tip is now, moved by d
        const now = IK.mul(mountMat, IK.mul(IK.fkFlange(jointsRad()), planner.toolTcp()));
        const to = [...now]; to[3] += d[0]; to[7] += d[1]; to[11] += d[2];
        reportCollision(withTarget(e, 'moveTipBy', to));
      }
    },

    async transitTip(pose, { speed = FULL_TIP_MPS, clearance = 0.10, ignore, spin = 'free', real: rn } = {}) {
      checkRun('transitTip');
      real(rn, 'transitTip');
      emit('transit_tip', { pose });
      try {
        const plan = planner.planTransit(jointsRad(), pose,
          { speed, clearance, ignore, spin, held: heldInfo(), scene: sceneInfo() });
        for (const r of plan.rejected) log(`  ✗ candidate ${r.name}: would hit ${r.item}`);
        logCmd(`transitTip ${plan.name} · ${plan.est.toFixed(1)} s est (${plan.candidates} candidates)`);
        await animate(plan.path, speed);
      } catch (e) { reportCollision(withTarget(e, 'transitTip', pose)); }
    },

    // descend (or advance) until the held part or tool touches something;
    // resolves with what was touched and after how many metres
    async moveUntilTouch(dir, { speed = 0.02, maxDist = 0.12, minDist = 0, ignore, real: rn } = {}) {
      checkRun('moveUntilTouch');
      real(rn, 'moveUntilTouch');
      emit('move_until_touch', { dir, maxDist, minDist });
      logCmd(`moveUntilTouch [${dir.join(', ')}] up to ${(maxDist * 1000).toFixed(0)} mm`);
      const plan = planner.planUntilTouch(jointsRad(), dir,
        { maxDist, minDist, ignore, held: heldInfo(), scene: sceneInfo() });
      if (plan.path.length > 1) await animate(plan.path, speed);
      log(plan.item
        ? `  touched ${plan.item} after ${(plan.dist * 1000).toFixed(0)} mm`
        : `  no contact within ${(maxDist * 1000).toFixed(0)} mm`);
      return { dist_m: plan.dist, item: plan.item };
    },

    async setIO(name, value, { real: rn } = {}) {
      checkRun('setIO');
      real(rn, 'setIO');
      st.io[name] = value;
      emit('set_io', { name, value });
      log(`setIO ${name} = ${value}`);
    },

    async grasp(partId, { real: rn } = {}) {
      checkRun('grasp');
      real(rn, 'grasp');
      const node = partNodes.get(partId);
      if (!node) throw new Error(`grasp: unknown part '${partId}'`);
      flangeGroup.attach(node);
      st.held = partId;

      // seat the part: the vacuum pulls it flush onto the cup lip, closing
      // the approach standoff and any origin-vs-surface offset. Gap = the
      // smallest distance from the lip plane to the part's surface points
      // along the cup axis.
      const pts = probePts(partId);
      const byVacuum = !!(cellData.tools ?? []).find(t => t.id === opts.getToolId?.())?.vacuum;
      // (fingers hold a part where they close on it: nothing pulls it up)
      if (pts?.length && byVacuum) {
        const applyM = (m, p) => [
          m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
          m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
          m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];
        const lip = IK.mul(mountMat, IK.mul(IK.fkFlange(jointsRad()), planner.toolTcp()));
        const lp = IK.pos(lip), zl = IK.axis(lip, 2);
        const pm = liveMatrix(node);
        let gap = Infinity;
        for (const lp of pts) {
          const w = applyM(pm, lp);
          const d = (w[0] - lp[0]) * zl[0] + (w[1] - lp[1]) * zl[1] + (w[2] - lp[2]) * zl[2];
          if (d > -0.003 && d < gap) gap = d;  // in front of the lip only
        }
        if (Number.isFinite(gap) && gap > 1e-4 && gap < 0.02) {
          // pull the part `gap` toward the lip, in the flange frame
          const af = IK.axis(planner.toolTcp(), 2); // cup axis, flange frame
          node.position.x -= af[0] * gap;
          node.position.y -= af[1] * gap;
          node.position.z -= af[2] * gap;
          log(`  vacuum seats ${partId}: ${(gap * 1000).toFixed(1)} mm`);
        }
      }
      emit('grasp', { part: partId });
      log(`grasp ${partId}`);
    },

    async release({ real: rn, settle = true } = {}) {
      checkRun('release');
      real(rn, 'release');
      if (!st.held) return;
      const id = st.held;
      const node = partNodes.get(id);
      worldGroup.attach(node);
      node.updateMatrix();
      const e = node.matrix.elements;
      let mat = [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14], 0, 0, 0, 1];

      // PHYSICS (exact backend): the released part settles under gravity —
      // it drops the last millimetres and lies flat on whatever is below,
      // instead of hanging where the cup let go
      // settle: false — a part set into a fine fit (a recess a fraction of a
      // millimetre wider than it) stays exactly where it was placed: such a
      // fit has no honest rest pose in a collision model made of boxes
      const mjw = settle ? opts.getMjWorld?.() : null;
      if (mjw) {
        try {
          for (const sp of sceneInfo()) mjw.setPartPose(sp.id, sp.mat);
          mjw.setArm(jointsRad());
          // a few milliseconds of the settle per frame: the page keeps
          // drawing and answering the mouse while it is worked out
          const run = mjw.settleSteps(id);
          let settled, step;
          try {
            for (;;) {
              const until = performance.now() + 6;
              do step = run.next(); while (!step.done && performance.now() < until);
              if (step.done) { settled = step.value; break; }
              // (a hidden tab is given a timer tick only once a second — do
              // not hand it the thread at all)
              if (typeof document !== 'undefined' && !document.hidden) await new Promise(r => setTimeout(r, 0));
              if (st.aborted) throw new Error('aborted');
            }
          } finally { run.return(); }          // frees its model if cut short
          if (settled?.pose) {
            const drop = mat[11] - settled.pose[11];
            mat = settled.pose;
            if (settled.traj.length > 2 && Math.abs(drop) > 1e-3) {
              // PLAY the fall in real time (speed-scaled, pausable)
              await new Promise((resolve, reject) => {
                st.partAnim = { node, traj: settled.traj, t: 0, resolve, reject };
                st.busy = true;
              });
            } else {
              applyMatToNode(node, mat);
            }
            if (Math.abs(drop) > 1e-4) log(`  settles ${(drop * 1000).toFixed(1)} mm under gravity`);
          }
        } catch (err) {
          if (st.aborted) throw err;
          log(`  settle failed: ${err.message ?? err}`);
        }
      }
      emit('release', { part: id });
      log(`release ${id}`);
      st.held = null;
    },

    async waitMs(ms, { real: rn, fill } = {}) {
      checkRun('waitMs');
      real(rn, 'waitMs');
      emit('wait_ms', { ms });
      logCmd(`waitMs ${ms}`);
      await new Promise((resolve, reject) => {
        st.motions.push({ cmd: 'waitMs', seconds: ms / 1000, tip_m: 0, joints_deg: 0, fastest_dps: 0 });
        st.timer = { left_s: ms / 1000, all_s: ms / 1000, onProgress: filling(fill, 'waitMs'), resolve, reject };
        st.busy = true;
      });
    },

    log(msg) { emit('log', { msg }); log(`step: ${msg}`); },
  };

  // a command's note is shown until that command ends — however it ends
  for (const k of ['moveJointsDeg', 'moveFlange', 'moveTip', 'moveTipBy', 'transitTip', 'moveUntilTouch', 'setIO', 'grasp', 'release', 'waitMs', 'putTool', 'takeTool']) {
    const run = api[k];
    api[k] = async (...args) => { try { return await run(...args); } finally { realNotes.end(); } };
  }

  // ---------- tool stands ----------
  function standFor(id) {
    const s = (cellData.changer?.stands ?? []).find(x => x.tool_id === id);
    if (!s) throw new Error(`the tool '${id}' has no stand in the tool rack`);
    return s;
  }
  const dockOf = s => IK.fromXyzRpy(s.pose_table.xyz_m, s.pose_table.rpy);
  // how far the flange is from a stand's dock — null when it is there (2 mm, 2 degrees)
  function offDock(s) {
    const fl = IK.mul(mountMat, IK.fkFlange(jointsRad())), d = dockOf(s);
    const mm = Math.hypot(fl[3] - d[3], fl[7] - d[7], fl[11] - d[11]) * 1000;
    const ang = r2d(Math.acos(Math.min(1, Math.max(-1, (fl[0] * d[0] + fl[1] * d[1] + fl[2] * d[2] + fl[4] * d[4] + fl[5] * d[5] + fl[6] * d[6] + fl[8] * d[8] + fl[9] * d[9] + fl[10] * d[10] - 1) / 2))));
    return mm > 2 || ang > 2 ? `${mm.toFixed(1)} mm and ${ang.toFixed(1)}° away` : null;
  }

  // ---------- ctx ----------
  const findIn = (list, id) => list?.find(x => x.id === id);

  // an item's CURRENT pose in the table frame — parts move between runs,
  // so ctx matrices must come from the scene, not from layout.json
  function liveMatrix(node) {
    node.updateWorldMatrix(true, false);
    worldGroup.updateWorldMatrix(true, false);
    const m = worldGroup.matrixWorld.clone().invert().multiply(node.matrixWorld);
    const e = m.elements; // column-major → row-major
    return [e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14], 0, 0, 0, 1];
  }

  // the centroid of an item's TOP RIM (highest 12 mm band of its collision
  // samples), in the table frame. For an open pocket or tray this is the
  // cavity centre — fixture ORIGINS are CAD datums and often sit outside
  // the working geometry, so place onto topCenter, never onto the origin.
  const applyM = (m, p) => [
    m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
    m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
    m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11]];

  const probePts = id => opts.getMjWorld?.()?.probePoints?.(id) ?? null;

  function topCenterOf(id, matrix) {
    const pts = probePts(id);
    if (!pts?.length) return { center: [matrix[3], matrix[7], matrix[11]], longAxis: 0 };
    let zMax = -Infinity;
    for (const p of pts) if (p[2] > zMax) zMax = p[2];
    const band = pts.filter(p => p[2] >= zMax - 0.012);
    let nB = 0, zSum = 0;
    for (const p of band) { zSum += p[2]; nB++; }
    if (nB <= 10) return { center: [matrix[3], matrix[7], matrix[11]], longAxis: 0 };
    // xy centre from the band's OUTLINE (min-area rectangle), not its
    // centroid: point density drifts toward feature-heavy sides
    const rect = footprintRect(band, matrix);
    const zLocal = zSum / nB;
    const zWorld = matrix[8] * 0 + matrix[9] * 0 + matrix[10] * zLocal + matrix[11];
    return { center: [rect.cx, rect.cy, zWorld], longAxis: rect.azimuth };
  }

  const itemCtx = it => {
    const node = partNodes.get(it.id) ?? null;
    const matrix = node ? liveMatrix(node) : IK.fromXyzRpy(it.pose_table.xyz_m, it.pose_table.rpy);
    const top = topCenterOf(it.id, matrix);
    return {
      id: it.id, name: it.name,
      pose: it.pose_table,
      matrix,
      topCenter: top.center,
      topLongAxis: top.longAxis,
      node,
    };
  };

  /** @type {import('./cell').Ctx} */
  const ctx = {
    cell: cellData,
    // a tool's stand in the rack: where the flange docks, and the TIP pose (of whatever is on the arm now)
    // that puts the flange `lift` metres above the dock and `out` metres in front of the stand — its open
    // side, the stand fixture's own +x — for transitTip / moveTip
    stand: id => {
      const s = standFor(id), dock = dockOf(s);
      const fx = s.fixture_id && findIn(cellData.fixtures, s.fixture_id);
      const front = fx ? IK.axis(IK.fromXyzRpy([0, 0, 0], fx.pose_table.rpy), 0) : [1, 0, 0];
      return {
        name: s.name, fixture: s.fixture_id ?? null, dock,
        tip: (lift = 0, out = 0) => {
          const m = IK.mul(dock, planner.toolTcp());
          m[3] += front[0] * out; m[7] += front[1] * out; m[11] += lift + front[2] * out;
          return m;
        },
      };
    },
    part: id => { const it = findIn(cellData.parts, id); if (!it) throw new Error(`no part '${id}'`); return itemCtx(it); },
    fixture: id => { const it = findIn(cellData.fixtures, id); if (!it) throw new Error(`no fixture '${id}'`); return itemCtx(it); },
    // the part to pick next from a stack: the exposed one (see planner)
    nextOnStack: (stackId, partIds) => {
      const onStack = planner.exposedOnStack(partIds.map(id => ctx.part(id)), ctx.fixture(stackId).matrix);
      if (!onStack) throw new Error(`'${stackId}' is empty`);
      return onStack;
    },
    h: {
      suctionGrasp: planner.suctionGrasp,
      withLean: planner.withLean,
      withFlangeUpright: planner.withFlangeUpright,
      withCameraLevel: planner.withCameraLevel,
      leanAzimuth: planner.leanAzimuth,
      poseFacing: IK.poseFacing,
      poseZDown: IK.poseZDown,
      matPos: IK.pos,
      matAxis: IK.axis,
      matMul: IK.mul,
      add: (a, b) => a.map((v, i) => v + b[i]),
      scale: (a, k) => a.map(v => v * k),
      neg: a => a.map(v => -v),
      deg: d2r,
    },
  };

  return {
    api, ctx, update, abort, state: st, planner,
    snapJointsDeg: deg => setJointsRad(deg.map(d2r)),
    pause: () => { st.paused = true; },
    resume: () => { st.paused = false; },
    step: () => { st.stepping = true; st.paused = false; },
    setSpeed: v => { st.speed = v; },
    /** The tool on the arm now. */
    toolId: () => opts.getToolId?.() ?? null,
    setCollisionCheck: v => { st.collisionCheck = v; },
    reset: () => { st.aborted = false; st.paused = false; st.stepping = false; realNotes.clear(); st.motions = []; },
    /**
     * Everything the arm, its tool and what it holds touch RIGHT NOW, with
     * nothing ignored — the arm itself included: [{ link, item, dist, point }].
     * For an audit of a whole run (scripts/collisions.mjs).
     */
    collisionsNow(margin = undefined) {
      const mjw = opts.getMjWorld?.();
      if (mjw) for (const sp of sceneInfo()) mjw.setPartPose(sp.id, sp.mat);
      return planner.configHits(jointsRad(), new Set(), heldInfo(), margin);
    },
    /** Take away what was filled in (epoxy and the like): for a scene reset. */
    resetFills,
    /** The methods this run named for the real robot: [{ use, why, at }]. */
    realNotes: () => realNotes.list(),
  };
}
