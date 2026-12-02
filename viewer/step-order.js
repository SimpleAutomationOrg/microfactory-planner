// The step list of the panel, as data: which steps are in the application's
// loop, in what order, and what a drag-and-drop does to that. Pure (no
// DOM), so the rules are tested under node; viewer/steps-panel.js draws it.
//
//   steps: [{ id, name, tool }]       every step file of the application
//   loop:  { name, steps: [id...] }   the manifest's loop — the ordered step ids

/**
 * The two parts of the list, top to bottom: the loop's steps in loop
 * order, then the steps that are not in it (kept for when they are needed
 * — a fallback, a demo), in the order the application lists them.
 */
export function sections(steps, loop) {
  const byId = new Map(steps.map(s => [s.id, s]));
  const mine = (loop?.steps ?? []).filter(id => byId.has(id));
  const used = new Set(mine);
  return {
    loop: mine.map(id => byId.get(id)),
    free: steps.filter(s => !used.has(s.id)),
  };
}

/**
 * Drop step `stepId` into the loop (`toLoop`) before position `index` of
 * the loop as it was shown, or out of it (`toLoop` false). Returns the new
 * step ids of the loop, and whether anything changed (only then is there
 * something to save).
 *  - into the loop: it is inserted there (moved, if it already was in it);
 *  - out of the loop: it leaves it but still exists. The order of the
 *    steps outside the loop is the application's, so nothing is saved for
 *    a drag that stays down there.
 */
export function moveStep(loopSteps, stepId, toLoop, index = 0) {
  const next = [...loopSteps];
  const i = next.indexOf(stepId);
  let at = index;
  if (i >= 0) { next.splice(i, 1); if (i < at) at--; }
  if (toLoop) next.splice(Math.max(0, Math.min(at, next.length)), 0, stepId);
  return { steps: next, changed: JSON.stringify(next) !== JSON.stringify(loopSteps) };
}

/**
 * What a step of the loop needs done before it can run ALONE: the loop's
 * steps that come before it, in order. None for the loop's first step and
 * for a step that is not in the loop — those start from the scene as it is.
 * (Running one step from a prepared scene: the viewer's ▶ on a row, and
 * `scripts/run-step.mjs --prepared`.)
 */
/**
 * How a step JOINS the one before it. Steps run back to back are one motion:
 * a step starts exactly where the last one ended — the arm where it is, the
 * same tool on it. The arm needs nothing: a step's first move is planned
 * from wherever the arm stands (its `entry` is only where it starts when it
 * is run ALONE). The tool does: a step that works with another tool than
 * the one on the arm was not led up to by a tool change — the runner puts
 * the tool on (by magic) and reports it:  { tool: 'from -> to' }, or null.
 */
export function joinOf(toolNow, step) {
  return step.tool && toolNow !== step.tool ? { tool: `${toolNow ?? 'none'} -> ${step.tool}` } : null;
}
/** One line about a join that had to be made up for. */
export const joinLine = (id, j) => `between steps: ${id} works with another tool than the one on the arm, and no step changed it (${j.tool})`;

export function stepsBefore(loopSteps, stepId) {
  const i = (loopSteps ?? []).indexOf(stepId);
  return i > 0 ? loopSteps.slice(0, i) : [];
}
