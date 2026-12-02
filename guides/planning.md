---
order: 1
title: Planning
when: turning a goal into a plan — what has to be done, in what order, what is decided and what is still open
---

# Planning the work

The user comes with a goal ("add the button to the assembly", "get this
cell ready for a new product"). Decide how it should be done — the order of
assembly, which gripper, what has to be made and what bought — and turn it
into a short, ordered list of concrete tasks.

- Read first: `application.json` (with the loop), `layout.json`, `items/`,
  `grippers/`, `steps/`, and the notes in `notes/`.
- Your goal is to find a solution. Before laying out a scene or choosing
  a gripper, read the robot's `hardware.md` (`cell_fr3/hardware.md`): the
  tools you have for it — arm, camera, grippers, vacuum, printer. It is
  there to make a solution easier to find, never to rule one out: what a
  task needs is tested, and what does not work one way is done another.
- Choose HOW each step will be done from `guides/methods.md` — the
  methods for finding parts and wires, inserting, screwing, inspecting —
  and when a step fails, look there for another way before changing the
  goal.
- The layout is yours to change: every fixture, the tool rack and its
  stands, machines in the cell can be moved or redesigned — only the
  arm's mounting position is fixed. Put the work where the arm reaches it
  comfortably and arrange the rest around that; never accept an awkward
  motion because of where an existing tool or stand happens to be.
- Lay the cell out so that moves are easy to plan:
  - the work in FRONT of the arm, 0.25 – 0.45 m from its base, where the
    elbow stays up and the wrist is in the middle of its range; trays and
    the nest on an arc at about the same distance, so going between them
    is mostly a turn of the base;
  - whatever a tool has to LEAN over, turned so that it leans sideways
    (along the arc) — a tool leaning toward the arm's own base tucks the
    wrist under the upper arm;
  - tall things (the tool rack, machines) behind or beside the work,
    never between two places the arm travels between, and nothing tall
    near where a long tool comes down;
  - one height for the places parts are picked and set down, and free air
    straight above each of them;
  - then MEASURE it instead of judging by eye: `scripts/collisions.mjs`
    (what touches what), a step's joint travel and speeds, and move the
    fixtures until both are calm (`guides/steps.md`).
- Whatever makes sense can be BOUGHT, PRINTED and ASSEMBLED: the cell
  has a 3D printer and any plastic may be used (`hardware.md`, "Making
  parts"), and the customer can put time and money into a setup. Plan the solution that works best — a
  printed fixture, a new gripper, a bought sensor — and say what it
  takes; do not shrink a plan to save a part or an hour.
- A new application already has the robot's basic grippers standing in
  the tool rack (small, medium and big suction cups, a screwdriver — see
  its `grippers/`). Plan with those first; design or buy another gripper
  when it does the job better, and say why.
- Keep the plan in `applications/<application>/notes/plan.md`: the goal,
  the tasks in order (each with whether it is done), the technical
  decisions taken and why, and the questions only the user can answer.
  Update it instead of rewriting it; mark what is done rather than deleting
  it.
- Order the tasks so each can start: decisions before design, geometry
  before the steps that use it, buying and costing once the parts are
  known.
- Ask the user what you cannot find out or sensibly decide — as a questions
  block when you can name the likely answers. One round of questions, then
  work; do not ask what the files already say.
- Then do the tasks, each by its own guide, and tick them off in the plan.
