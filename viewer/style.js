// How the cell is DRAWN: the style of the view. 'classic' is the view as it
// has been; 'minimal' and 'bright' dress the page round the view as well (their
// rules are in index.html, under body[data-style=…]); 'clean' and 'clean-light' are a plain industrial drawing of the
// same scene — matte surfaces with no shine, even light, soft shadows, every
// part's edges drawn as thin lines, colours quieted so that what moves and
// what matters stand out. Nothing about the scene changes: only how it is lit,
// coloured and outlined.
import * as THREE from 'three';

// `pastel`: coloured parts keep their hue and take this saturation and lightness (a palette, not a rendering);
// greys are drawn toward `grey` lightness. `glass`: how much the guard's box tints what is seen through it.
const BRIGHT = { background: 0xe3e7ee, table: 0xf8f9fb, holes: 0xccd2de, ink: 0x10141a, inkOpacity: 0.0, guard: 0xffffff, glass: 0.0, hemi: [0xffffff, 0xcdd3e0, 1.9], sun: 1.0, fill: 0.15, exposure: 1.22,
  pastel: { s: 0.14, l: 0.52 }, grey: 0.97, page: 'bright', ground: { color: 0x55637f, opacity: 0.26 }, brackets: 0xf26a1b, card: '#dock',
  // [hue, saturation, lightness] for each kind of fixture, in turn: neighbours differ in lightness as well as in hue
  fixtures: [[0.61, 0.50, 0.30], [0.58, 0.30, 0.62], [0.50, 0.45, 0.40], [0.60, 0.22, 0.78], [0.68, 0.32, 0.50], [0.46, 0.28, 0.60], [0.62, 0.40, 0.42]] };
const STYLES = {
  'calm': { background: 0xdfe4e9, table: 0x3b4658, holes: 0x2b3342, ink: 0x10141a, inkOpacity: 0.0, guard: 0x8a9cb0, glass: 0.0, hemi: [0xffffff, 0x7f8898, 1.45], sun: 1.25, fill: 0.2, exposure: 1.0,
    pastel: { s: 0.44, l: 0.67 }, grey: 0.86 },
  'calm-dusk': { background: 0x262d3a, table: 0x3b4658, holes: 0x2b3342, ink: 0x10141a, inkOpacity: 0.0, guard: 0x61748c, glass: 0.0, hemi: [0xffffff, 0x7f8898, 1.45], sun: 1.25, fill: 0.2, exposure: 1.0,
    pastel: { s: 0.52, l: 0.66 }, grey: 0.86 },
  // 'minimal': one light surface, the page round the view included (index.html, body[data-style=minimal]);
  // everything a near-white grey, the parts that are worked on the only colour, the guard a hairline, no hole pattern
  'minimal': { background: 0xf6f6f4, table: 0xecece9, holes: 0xbcbcb7, ink: 0x10141a, inkOpacity: 0.0, guard: 0xb4b7ba, glass: 0.0, hemi: [0xffffff, 0xd9dadb, 1.75], sun: 0.8, fill: 0.15, exposure: 1.0,
    pastel: { s: 0.34, l: 0.62 }, grey: 0.93, page: true },
  // 'bright': a small model of the cell on a pale ground, where COLOUR SAYS WHAT A THING IS. The robot and the
  // table are white; every kind of fixture has a cool tone of its own (`fixtures`, given out in the order the
  // kinds come), so that two fixtures side by side do not run together; the PARTS — what the job handles — are
  // the one warm colour on the table, orange, a shade for each kind (`parts`); the tools are dark (`tool`).
  // Short soft shadows fall on the ground. The page is the view from edge to edge with the controls on a card
  // over it (index.html, body[data-style=bright]); what the pointer is on, and the part the arm carries, are
  // marked by corner brackets. 'bright-tools' is the same with the orange on the TOOLS and the parts sand.
  'bright': { ...BRIGHT, tool: [0.61, 0.16, 0.24], parts: [[0.055, 1.0, 0.47], [0.11, 1.0, 0.50], [0.015, 0.85, 0.55], [0.085, 0.80, 0.70]] },
  'bright-tools': { ...BRIGHT, tool: [0.055, 1.0, 0.47], parts: [[0.10, 0.45, 0.74], [0.09, 0.40, 0.60], [0.11, 0.50, 0.84], [0.08, 0.35, 0.50]] },
  'clean': { background: 0x15191e, table: 0x262c33, holes: 0x161a1f, ink: 0x06080a, inkOpacity: 0.55, guard: 0x4f6f8f, hemi: [0xffffff, 0x6f7780, 1.55], sun: 1.05, fill: 0.25, exposure: 1.0, saturation: 0.62 },
  'clean-light': { background: 0xeceff2, table: 0xd4d9df, holes: 0xaeb5bd, ink: 0x1b232c, inkOpacity: 0.6, guard: 0x7f93a8, hemi: [0xffffff, 0xb9c0c8, 1.7], sun: 0.95, fill: 0.2, exposure: 1.0, saturation: 0.62 },
};

export function createStyles({ renderer, scene, lights, camera = null, held = () => null, liquidOf = () => null }) {
  let now = 'classic', ink = null;
  let ground = null, brackets = null, hovered = null, lift = 0;
  const turn = new Map();        // 'fixture/holder' -> 0, 1, 2 …: which of a style's tones a kind of thing takes
  const toneOf = (list, role, kind) => { const k = `${role}/${kind}`; if (!turn.has(k)) turn.set(k, [...turn.keys()].filter(x => x.startsWith(role + '/')).length); return list[turn.get(k) % list.length]; };
  const classic = { background: scene.background, hemi: [lights.hemi.color.getHex(), lights.hemi.groundColor.getHex(), lights.hemi.intensity], sun: lights.sun.intensity, fill: lights.fill.intensity, fillColor: lights.fill.color.getHex(),
    exposure: renderer.toneMappingExposure, tone: renderer.toneMapping, shadow: renderer.shadowMap.type, radius: lights.sun.shadow.radius };
  const hsl = { h: 0, s: 0, l: 0 };

  async function loadInk() {
    if (ink) return ink;
    const [{ LineSegments2 }, { LineSegmentsGeometry }, { LineMaterial }] = await Promise.all([
      import('three/addons/lines/LineSegments2.js'), import('three/addons/lines/LineSegmentsGeometry.js'), import('three/addons/lines/LineMaterial.js')]);
    return (ink = { LineSegments2, LineSegmentsGeometry, LineMaterial, material: new LineMaterial({ color: 0x000000, linewidth: 1.1, transparent: true, opacity: 0.55 }) });
  }
  // every mesh: its material made matte and quiet (and given back), its sharp edges drawn
  function dress(style) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (ink) { ink.material.resolution.copy(size); ink.material.linewidth = Math.max(1, renderer.getPixelRatio() * 0.8); }
    scene.traverse(o => {
      if (o.userData.inkOf) { o.visible = !!style && style.inkOpacity > 0; return; }
      if (o === brackets || o === ground) return;
      const role = o.userData.styleRole;
      if (!o.isMesh && !(o.isLine && role)) return;       // (the guard's edges are lines: coloured by the style too)
      for (const m of [].concat(o.material)) {
        if (!m || m === liquidOf() || !m.color) continue;
        m.userData.classic ??= { color: m.color.getHex(), roughness: m.roughness, metalness: m.metalness, opacity: m.opacity };
        const c = m.userData.classic;
        if (!style) { m.color.setHex(c.color); m.opacity = c.opacity; m.visible = true; if ('roughness' in m) { m.roughness = c.roughness; m.metalness = c.metalness; } continue; }
        if (role === 'table') m.color.setHex(style.table);
        else if (role === 'holes') m.color.setHex(style.holes);
        else if (role === 'guard-lines') m.color.setHex(style.guard);
        else if (role === 'guard-glass') { m.opacity = style.glass ?? c.opacity; m.visible = m.opacity > 0.001; }
        else if (!m.transparent && style.fixtures && (role === 'fixture' || role === 'part' || role === 'tool')) {
          m.color.setHex(c.color).getHSL(hsl);
          const t = role === 'tool' ? style.tool : toneOf(role === 'part' ? style.parts : style.fixtures, role, o.userData.styleKind);
          // (a part that has a colour of its own keeps its hue: a green board stays a green board)
          if (role === 'part' && hsl.s >= 0.30) m.color.setHSL(hsl.h, 0.5, 0.48);
          else m.color.setHSL(t[0], t[1], t[2] + (hsl.l - 0.6) * 0.15);
        }
        else if (!m.transparent && style.pastel) {
          m.color.setHex(c.color).getHSL(hsl);
          if (hsl.s < 0.30) m.color.setHSL(hsl.h, hsl.s * 0.4, style.grey + (hsl.l - 0.6) * 0.22);                     // greys: light, even, barely tinted
          else {                                                                                                         // colours: one saturation, near one lightness
            // (`other`: a hue that is not the blue of the equipment is quieter — a second colour, not a rival)
            const p = style.pastel.other && !(hsl.h > 0.5 && hsl.h < 0.78) ? style.pastel.other : style.pastel;
            m.color.setHSL(hsl.h, p.s, p.l + (hsl.l - 0.5) * 0.3);
          }                                // colours: one saturation, near one lightness
        }
        else if (!m.transparent) { m.color.setHex(c.color).getHSL(hsl); m.color.setHSL(hsl.h, hsl.s * style.saturation, hsl.l); }
        if ('roughness' in m && !m.transparent) { m.roughness = 1; m.metalness = 0; }
      }
      if (!o.isMesh || !style || !ink || !(style.inkOpacity > 0) || o.isInstancedMesh || o.userData.inked || role === 'table') return;
      o.userData.inked = true;
      const m0 = [].concat(o.material)[0];
      if (!o.geometry?.attributes?.position || m0 === liquidOf() || m0?.transparent || o.geometry.attributes.position.count > 600000) return;
      const edges = new THREE.EdgesGeometry(o.geometry, 32);
      if (!edges.attributes.position.count) return;
      const lines = new ink.LineSegments2(new ink.LineSegmentsGeometry().setPositions(edges.attributes.position.array), ink.material);
      lines.userData.inkOf = true; lines.raycast = () => {};
      for (const mat of [].concat(o.material)) { mat.polygonOffset = true; mat.polygonOffsetFactor = 1; mat.polygonOffsetUnits = 1; }
      o.add(lines);
    });
  }
  // the ground the cell stands on: nothing but the shadows that fall on it (the background shows through)
  function groundUnder(style) {
    if (!style?.ground) { if (ground) ground.visible = false; return; }
    let plate = null;
    scene.traverse(o => { if (o.userData.styleRole === 'table') plate = o; });
    if (!plate) return;
    if (!ground) {
      ground = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), new THREE.ShadowMaterial());
      ground.receiveShadow = true; ground.raycast = () => {}; ground.userData.styleRole = 'ground';
    }
    if (ground.parent !== plate.parent) plate.parent.add(ground);
    ground.position.set(plate.position.x, plate.position.y, plate.position.z * 2 - 0.0005);
    ground.material.color.setHex(style.ground.color); ground.material.opacity = style.ground.opacity;
    ground.visible = true;
  }
  // corner brackets round one thing: the part the arm carries, else what the pointer is on (fainter)
  function mark(style) {
    const what = style?.brackets && ink ? (held() ?? hovered) : null;
    if (!what) { if (brackets) brackets.visible = false; return; }
    if (!brackets) {
      const at = [], k = 0.24;
      for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) {
        at.push(x, y, z, x - Math.sign(x) * k, y, z, x, y, z, x, y - Math.sign(y) * k, z, x, y, z, x, y, z - Math.sign(z) * k);
      }
      const { LineMaterial } = ink;
      brackets = new ink.LineSegments2(new ink.LineSegmentsGeometry().setPositions(at), new LineMaterial({ transparent: true }));
      brackets.raycast = () => {}; brackets.userData.inkOf = false; brackets.renderOrder = 5;
      scene.add(brackets);
    }
    const box = new THREE.Box3().setFromObject(what);
    if (box.isEmpty()) { brackets.visible = false; return; }
    box.expandByScalar(0.004);
    box.getCenter(brackets.position); box.getSize(brackets.scale);
    const m = brackets.material;
    m.color.setHex(style.brackets); m.opacity = what === hovered && what !== held() ? 0.45 : 1;
    renderer.getDrawingBufferSize(m.resolution); m.linewidth = renderer.getPixelRatio() * 1.6;
    brackets.visible = true;
  }
  // the controls stand on a card over the bottom of the view: the picture is lifted by half the card's height,
  // so that the cell stays in the middle of what is left free
  function liftView(style) {
    if (!camera) return;
    const card = style?.card && document.querySelector(style.card);
    const want = card ? Math.round((innerHeight - card.getBoundingClientRect().top) / 2) : 0;
    const el = renderer.domElement, w = el.clientWidth, h = el.clientHeight;
    const key = `${want}/${w}/${h}`;
    if (key === lift) return;
    lift = key;
    if (want > 0 && w && h) camera.setViewOffset(w, h, 0, want, w, h); else camera.clearViewOffset();
  }
  async function set(name) {
    if (name !== 'classic' && !STYLES[name]) throw new Error(`no style '${name}': classic, ${Object.keys(STYLES).join(', ')}`);
    now = name;
    const s = STYLES[name] ?? null;
    // (a style may dress the page round the view as well: its rules are in index.html)
    if (s?.page) document.body.dataset.style = s.page === true ? name : s.page; else delete document.body.dataset.style;
    if (s) { await loadInk(); ink.material.color.setHex(s.ink); ink.material.opacity = s.inkOpacity; }
    scene.background = s ? new THREE.Color(s.background) : classic.background;
    const h = s ? s.hemi : classic.hemi;
    lights.hemi.color.setHex(h[0]); lights.hemi.groundColor.setHex(h[1]); lights.hemi.intensity = h[2];
    lights.sun.intensity = s ? s.sun : classic.sun;
    lights.fill.intensity = s ? s.fill : classic.fill;
    lights.fill.color.setHex(s ? 0xffffff : classic.fillColor);       // no coloured light in the clean styles: the colours are the palette's
    renderer.toneMapping = s ? THREE.NeutralToneMapping : classic.tone;
    renderer.toneMappingExposure = s ? s.exposure : classic.exposure;
    // soft-edged shadows in the clean styles
    const type = s ? THREE.VSMShadowMap : classic.shadow;
    lights.sun.shadow.radius = s ? (s.pastel ? 10 : 6) : classic.radius; lights.sun.shadow.blurSamples = s ? 16 : 8;
    if (renderer.shadowMap.type !== type) { renderer.shadowMap.type = type; lights.sun.shadow.map?.dispose(); lights.sun.shadow.map = null; }
    scene.traverse(o => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
    dress(s); groundUnder(s); mark(s); liftView(s);
    return name;
  }
  // (a tool that has just come onto the arm, a rack redrawn: dressed too)
  const refresh = () => { const s = STYLES[now]; if (!s) return; dress(s); groundUnder(s); mark(s); liftView(s); };
  /** What the pointer is on (an object of the scene, or null): marked in the styles that mark things. */
  const hover = o => { hovered = o && !o.userData.styleRole ? o : null; };
  return { set, refresh, hover, get name() { return now; }, names: ['classic', ...Object.keys(STYLES)] };
}
