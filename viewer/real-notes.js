// The METHOD a step would use on the real robot, where that is not obvious.
//
// This project makes the SIMULATION; the program for the real robot is made
// by another system. What the simulation owes the engineer watching it is
// the high-level picture of how the real robot would do the same thing —
// and only where that differs in a way an average robotics engineer would
// not take for granted: a tight fit lowered straight down here is
// force-guided insertion there. The command that does that part says so
// with its `real` option:
//
//   await cell.moveTipBy([0, 0, -0.10], { speed: 0.1 });            // down to the pocket: nothing to say
//   await cell.moveUntilTouch([0, 0, -1], { maxDist: 0.06,           // INTO the pocket
//     real: { use: 'force-guided insertion', why: 'the pocket fits tighter than the arm places' } });
//
// The viewer shows ONE SHORT PHRASE under the robot — "Force-guided
// insertion" — for as long as THAT command runs, and no longer. So give
// the action a command of its own: split a move where the method begins.
//
// `real` is  a string (the method's name)  |  { use, why? }  |  false / absent (nothing to say).
// `use` is the phrase shown: two to four words, as in guides/methods.md.
// `why` is not shown over the scene; it goes to the log and the run's report.
//
// NOT said, because they are obvious and would only be noise: that the real
// cell has to find where things are, that a touch is felt by a sensor, that
// a grip is checked. Nothing is noted unless a step asks for it.
//
// Pure, node-testable; cell-host.js owns one of these per cell.

/** `real` as written in a step → { use, why } or null. */
export function realNote(real) {
  if (real === false || real === undefined || real === null) return null;
  if (typeof real === 'string') return real.trim() ? { use: real.trim(), why: '' } : null;
  if (typeof real === 'object' && typeof real.use === 'string' && real.use.trim())
    return { use: real.use.trim(), why: typeof real.why === 'string' ? real.why.trim() : '' };
  throw new Error("real: a string (the method the real robot uses), { use, why }, or false");
}

/** The phrase the viewer shows: "Force-guided insertion". */
export const realHeadline = n => n.use.charAt(0).toUpperCase() + n.use.slice(1);

/** One line for a log or a report. */
export const realLine = n => `on the real robot: ${n.use}${n.why ? ` — ${n.why}` : ''}`;

/**
 * The notes of one run. `list()` holds each different note once (a run's
 * report); `begin`/`end` bracket the command that carries a note, and
 * `show(note | null)` is called with the note while it runs and with null
 * when it ends — every time, also for a note already listed.
 */
export function makeRealNotes({ tell = () => {}, show = () => {} } = {}) {
  let list = [], now = null;
  return {
    /** A command starts. @returns the note it carries, or null */
    begin(real, at) {
      const n = realNote(real);
      if (!n) return null;
      const kept = { ...n, at };
      if (!list.some(o => o.use === n.use && o.why === n.why)) { list.push(kept); tell(kept); }
      now = kept;
      show(kept);
      return kept;
    },
    /** The command ended (also by failing or being stopped). */
    end() { if (now) { now = null; show(null); } },
    list: () => list.map(n => ({ ...n })),
    clear() { list = []; if (now) { now = null; show(null); } },
  };
}
