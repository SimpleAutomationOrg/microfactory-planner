// The step list in the dock: one column — the loop's steps in order, and
// right below them the steps that are not in the loop. Rows are dragged to
// reorder the loop or to move a step in or out of it; the order is saved
// to the application's manifest by the server. The rules live in
// step-order.js; this file is the DOM.
import { sections, moveStep, stepsBefore } from './step-order.js';

const MARK = { idle: '', running: '▶', done: '✓', failed: '✗', stopped: '■' };

/**
 * opts: { el, steps, loop: { name, steps }, onSelect(step),
 *         onRun(step, { asIs }) — ▶ on a row; asIs (Shift-click): from the scene as it stands,
 *                                 without preparing it (see stepsBefore),
 *         onSave(stepIds) -> Promise,
 *         fixed: the order is shown, not changed here — no dragging (the
 *                page beside a chat: the loop is changed by asking there) }
 * Returns { select(id), setState(id, state), selected(), loopSteps(), stepsBefore(id) }.
 */
export function createStepsPanel({ el, steps, loop, onSelect, onRun, onSave, fixed = false }) {
  let selected = null;
  let order = [...(loop?.steps ?? [])];
  const state = new Map();           // step id -> 'running' | 'done' | 'failed' | 'stopped'
  let dragging = null;               // id of the row being dragged
  const marker = document.createElement('div');
  marker.className = 'steps-drop';

  function render() {
    marker.remove();
    el.innerHTML = '';
    const { loop: inLoop, free } = sections(steps, { steps: order });
    el.appendChild(section(true, `Loop · ${loop?.name ?? 'loop'}`, inLoop, fixed ? 'no step is in the loop yet' : 'drag a step here to put it in the loop'));
    el.appendChild(section(false, 'Not in the loop', free,
      steps.length ? 'every step is in the loop' : 'no steps yet — ask the agent for one (steps/<name>.ts)'));
  }

  function section(isLoop, title, list, emptyText) {
    const box = document.createElement('div');
    box.className = 'steps-sec' + (isLoop ? '' : ' steps-free');
    const head = document.createElement('div');
    head.className = 'steps-head';
    head.textContent = title;
    box.appendChild(head);
    list.forEach((s, i) => box.appendChild(row(s, isLoop, i)));
    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'steps-empty';
      empty.textContent = emptyText;
      box.appendChild(empty);
    }
    if (!fixed) {
      box.addEventListener('dragover', ev => over(ev, box));
      box.addEventListener('drop', ev => drop(ev, box, isLoop));
    }
    return box;
  }

  function row(s, isLoop, i) {
    const r = document.createElement('div');
    const st = state.get(s.id) ?? 'idle';
    r.className = `step-row st-${st}` + (s.id === selected ? ' sel' : '');
    r.draggable = !fixed;
    r.dataset.id = s.id;
    if (!fixed) r.title = `${s.id}.ts${s.tool ? ` · ${s.tool}` : ''} — drag to reorder`;
    // (where nothing can be dragged the grip stays in sight, switched off, and says where the order is changed)
    r.innerHTML = `<span class="grip${fixed ? ' off' : ''}"${fixed ? ' data-note="To reorder the loop, ask Claude in the chat"' : ''}>⠿</span><span class="num"></span><span class="name"></span>` +
      '<span class="mark"></span><button>▶</button>';
    // a step further down the loop runs alone from a PREPARED scene: what comes before it is done first, unseen
    r.querySelector('button').title = isLoop && i > 0
      ? 'run this step alone, from a prepared scene: the scene is reset and the loop\'s earlier steps are done first, unseen (Shift-click: from the scene as it is)'
      : 'run this step';
    r.querySelector('.num').textContent = isLoop ? String(i + 1) : '·';
    r.querySelector('.name').textContent = s.name ?? s.id;
    r.querySelector('.mark').textContent = MARK[st];
    r.addEventListener('click', ev => { if (ev.target.tagName !== 'BUTTON') select(s.id); });
    r.querySelector('button').addEventListener('click', ev => { select(s.id); onRun(s, { asIs: ev.shiftKey }); });
    r.addEventListener('dragstart', ev => {
      dragging = s.id;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', s.id);
      r.classList.add('dragging');
    });
    r.addEventListener('dragend', () => { dragging = null; marker.remove(); r.classList.remove('dragging'); });
    return r;
  }

  // where in `box` a drop at this height lands: before the first row whose
  // middle is below the pointer, else at the end
  function slot(ev, box) {
    const rows = [...box.querySelectorAll('.step-row')];
    const i = rows.findIndex(r => { const b = r.getBoundingClientRect(); return ev.clientY < b.top + b.height / 2; });
    return { index: i < 0 ? rows.length : i, before: i < 0 ? null : rows[i] };
  }
  function over(ev, box) {
    if (!dragging) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
    const { before } = slot(ev, box);
    if (before) box.insertBefore(marker, before);
    else box.appendChild(marker);
  }
  async function drop(ev, box, isLoop) {
    if (!dragging) return;
    ev.preventDefault();
    const res = moveStep(order, dragging, isLoop, slot(ev, box).index);
    dragging = null;
    if (!res.changed) { render(); return; }
    const before = order;
    order = res.steps;
    render();
    try {
      await onSave(order);
    } catch (e) {
      order = before;                 // not saved: show what is on disk
      render();
      throw e;
    }
  }

  function select(id) {
    const s = steps.find(x => x.id === id);
    if (!s) return;
    selected = id;
    render();
    onSelect(s);
  }

  render();
  return {
    select,
    selected: () => selected,
    /** The loop's steps, in order, as shown now. */
    loopSteps: () => sections(steps, { steps: order }).loop,
    /** The loop's steps that come before this one, as shown now: what running it alone prepares first. */
    stepsBefore(id) {
      const inLoop = sections(steps, { steps: order }).loop;
      const before = new Set(stepsBefore(inLoop.map(s => s.id), id));
      return inLoop.filter(s => before.has(s.id));
    },
    setState(id, st) { state.set(id, st); render(); },
  };
}
