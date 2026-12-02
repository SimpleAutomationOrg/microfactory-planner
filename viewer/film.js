// How material that arrives during a run LOOKS (epoxy, glue, paste), and how
// the page is RECORDED at work.
//
//  - A part that fills (item.json, `fills`) is drawn as a liquid: glossy, with
//    reflections of a room. It rises in place as a move dispenses it; the flow
//    itself is not shown (a bead drawn behind the needle was tried, and looked
//    cheap).
//  - A RECORDING is the page itself, as a person uses it — the view, the dock,
//    the buttons — taken frame by frame (scripts/film.mjs drives it with a real
//    mouse: drags, the wheel, clicks). While it is made the page's own clock
//    stops, and each frame the run is advanced by exactly the time that frame
//    stands for, so a recording is smooth, and the same on any machine.
import * as THREE from 'three';

export function createFilm({ renderer, getHost, hooks, view = null }) {
  // ---------- the liquid ----------
  const liquid = new THREE.MeshPhysicalMaterial({
    color: 0xa85a02, roughness: 0.1, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03,
    ior: 1.5, envMapIntensity: 0.9,
    // half see-through: the pins and the pocket's floor show in it, as they do in a clear potting epoxy
    transparent: true, opacity: 0.6, depthWrite: false,
  });
  let room = null;                 // the reflections' room, made once (below)
  import('three/addons/environments/RoomEnvironment.js').then(({ RoomEnvironment }) => {
    const pm = new THREE.PMREMGenerator(renderer);
    room = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();
    liquid.envMap = room; liquid.needsUpdate = true;
  }).catch(e => console.warn('no room for reflections:', e?.message ?? e));

  // a part that fills: its mesh takes the liquid's material (in the item's own colour)
  function dressFill(node, color = null) {
    const mat = color ? Object.assign(liquid.clone(), { color: new THREE.Color(...color) }) : liquid;
    node.traverse(o => { if (o.isMesh) { o.material = mat; o.castShadow = false; } });
  }

  // ---------- recording the page ----------
  const film = { filming: false };
  // the pointer, drawn (a page with no screen has none): an arrow that follows the mouse, a ring where it presses
  let pointer = null, ring = null, ringFrames = 0;
  function showPointer() {
    if (pointer) return;
    pointer = document.createElement('div');
    pointer.innerHTML = '<svg width="22" height="30" viewBox="0 0 22 30"><path d="M2 2 L2 23 L7.5 18 L11.5 27 L15 25.5 L11 16.5 L19 16.5 Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    ring = document.createElement('div');
    for (const [el, css] of [[pointer, 'width:22px;height:30px;margin:-2px 0 0 -2px;'], [ring, 'width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid rgba(255,255,255,0.9);background:rgba(120,180,255,0.25);display:none;']]) {
      el.style.cssText = `position:fixed;left:-100px;top:-100px;z-index:2147483647;pointer-events:none;${css}`;
      document.body.appendChild(el);
    }
    const at = e => { for (const el of [pointer, ring]) { el.style.left = `${e.clientX}px`; el.style.top = `${e.clientY}px`; } };
    for (const type of ['pointermove', 'mousemove', 'pointerdown', 'wheel']) window.addEventListener(type, at, true);
    window.addEventListener('pointerdown', () => { ring.style.display = 'block'; ringFrames = 1e9; }, true);
    window.addEventListener('pointerup', () => { ringFrames = 6; }, true);
  }
  // `pointer: false`: a recording in which nobody points — the view is taken from place to place instead.
  // `margin: [x, y]`: the page is stood a little way in from the edges of the window, on a plain ground, so that
  // a picture of the whole window shows the page AS a page — its top edge, its sides — and not only its contents.
  // Returns where the 3D view is in the window, for the recorder to aim its picture at.
  function begin({ pointer: shown = true, margin = null } = {}) {
    film.filming = true;
    window.MICROFACTORY_NO_DRAW = false;
    if (shown) showPointer();
    if (margin) {
      const st = document.createElement('style');
      st.id = 'film-frame';
      // (a transform on the body makes it the frame that fixed parts of the page are placed in)
      st.textContent = `html { background: #06080b !important; }
        body { position: fixed !important; inset: ${margin[1]}px ${margin[0]}px !important; transform: translate(0, 0); overflow: hidden; border-radius: 10px; outline: 1px solid #2a3442; }`;
      document.head.appendChild(st);
      window.dispatchEvent(new Event('resize'));
    }
    const r = renderer.domElement.parentElement.getBoundingClientRect();
    return { view: [r.left, r.top, r.width, r.height], window: [window.innerWidth, window.innerHeight] };
  }
  function end() { film.filming = false; document.getElementById('film-frame')?.remove(); window.dispatchEvent(new Event('resize')); }
  // the run between two commands is thinking (planning the next move), and a scene being prepared for a step
  // run alone is not shown: no time of the recording passes meanwhile
  async function settle() {
    const host = getHost();
    for (let i = 0; i < 20000 && hooks.running?.() && (!host.state.busy || hooks.unseen?.()); i++) await new Promise(r => setTimeout(r, 0));
  }
  // one frame: `dt` seconds of the run pass (and of the view: its easing after a drag), then the page draws itself.
  // `cam` — { eye, at, fov } in the table frame, metres and degrees — puts the page's own view there first
  // (the same view a person turns with the mouse: the recording takes it where a hand would).
  // `quiet`: nothing is drawn — a rehearsal, to learn when things happen.
  async function step(dt = 1 / 30, viewDt = 1 / 30, cam = null, quiet = false) {
    const host = getHost();
    await settle();
    if (cam && view) {
      view.world.updateMatrixWorld(true);
      view.camera.position.copy(view.world.localToWorld(new THREE.Vector3(...cam.eye)));
      view.controls.target.copy(view.world.localToWorld(new THREE.Vector3(...cam.at)));
      if (cam.fov && Math.abs(view.camera.fov - cam.fov) > 1e-6) { view.camera.fov = cam.fov; view.camera.updateProjectionMatrix(); }
    }
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    for (let i = 0; i < n && dt > 0; i++) { host.update(dt / n); await settle(); }
    if (ring && ringFrames < 1e8 && --ringFrames <= 0) ring.style.display = 'none';
    // drawn in the browser's own frame, and the next frames waited for: then this picture is the one on the page
    if (!quiet) await new Promise(res => requestAnimationFrame(() => { hooks.drawFrame(viewDt);
      requestAnimationFrame(() => requestAnimationFrame(res)); }));
    return { running: !!hooks.running?.(), busy: !!host.state.busy, step: hooks.stepNow?.() ?? null, said: film.said ?? null,
      command: host.state.busy ? (host.state.current ?? '').split(' ')[0] : null, fills: { ...host.state.fills } };
  }
  // what the step itself last said (cell.log): a recording's script tells by it where the run is
  const note = msg => { if (/^step:/.test(msg)) film.said = msg.replace(/^step:\s*/, ''); };

  window.film = { begin, end, step };
  return { dressFill, note, get filming() { return film.filming; } };
}
