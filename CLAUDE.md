# microfactory

A simulated robot cell: a ROBOT (arm, mount, table, guard, IO) with an
APPLICATION set up on it (grippers, tool rack, fixtures, parts, steps),
both as data; a three.js viewer that executes steps with IK, collision
checking and physics; and an AGENT — Claude, in the chat the user is
talking in — who is the cell's engineer and makes every change. No build
step for the viewer.

## Who it is for

An average robotics engineer, and the one measure of a decision is whether
it makes their work more CONVENIENT: less to set up, less to learn, fewer
steps to a running cell.

There is NO requirement to work offline, to be self-contained, or to do
without accounts. Online services, sign-ins, cloud storage, hosted APIs
and downloads are all fine — and are the right choice whenever they make
the thing easier to use. Never argue against a feature, or steer the user
away from one, on the grounds that it needs the network, an account or a
service; weigh only what it costs the engineer in effort against what it
gives them.

## Goal

The user gives Claude one line — `run <this repository's URL>` — and gets
the cell BESIDE THE CHAT: a page next to the conversation (an artifact)
that they watch and run, and Claude as its engineer. They give up no
access to their computer and install nothing.

- **The agent is the chat's own Claude.** There is no assistant inside
  the page and no chat panel in it. Everything the cell needs done —
  layouts, parts, steps, the loop — is asked for in the chat.
- **The clone in the chat's sandbox is the source of truth.** Claude
  works there with the terminal: the node scripts of the geometry
  pipeline (STEP to mesh, modelling), running steps, git. The page is
  COMPILED from that folder whenever something changed
  (`node scripts/live.mjs`: run the loop headless, build, print the
  publish call) and changes nothing itself: no New, no Import, no
  dragging of the loop there.
- **Everything the agent needs to see or measure works with no viewer**:
  `scripts/shot.mjs` (the REAL page in a headless browser: the viewer's
  own pictures, after a run if asked — what the user sees),
  `scripts/run-step.mjs --headless` (with `--shot`: drawn pictures of
  the scene; `--boxes`: what the physics collides with),
  `scripts/scene.mjs` (what is wrong with the layout, measurements,
  contacts), `scripts/collisions.mjs` (everything that touched anything
  during a run — the arm against itself included),
  `scripts/motion.mjs` (what a run's motion costs: time, travel, detours),
  `scripts/film.mjs` (a recording of the real page at work, frame by
  frame: the view turned by a real mouse or taken from place to place,
  the pace set passage by passage — nothing added to the picture),
  `scripts/look.mjs`. A pose the arm cannot reach says where
  the tip was asked to go. A
  feature the agent cannot check headless is not finished.

The page runs THREE ways, and a change to `viewer/` must keep all three
working:

1. **live** — the page beside a chat: `scripts/build-artifact.mjs --live`,
   the working tree as it is, the person's own private artifact
   (`artifact.local.json`);
2. **shared** — a link for anyone: `--share`, exactly the commit, the
   starter application only, no assistant; the visitor may rearrange it
   in their own browser;
3. **served** — `python3 viewer/serve.py` in a clone on a computer, for
   developing the project: live reload, and `run-step.mjs` runs in the
   open viewer.

In 1 and 2 there is no server: `viewer/share.js` puts a page engine
behind the viewer's requests (`viewer/page-engine.js`), answering from
the pack the artifact carries (`viewer/page-fs.js`). They ask for one
capability, `downloads` (Export). Publishing either is the project skill
**`/publish-app`**. Details: AGENTS.md — "Run" (what the one line sets
off), "The page with no computer behind it".

Run it on a computer: `python3 viewer/serve.py` (live reload; `/__steps`
lists steps). Run a step without clicking:
`node scripts/run-step.mjs <application> <step>` (runs in the open
viewer, prints the outcome and where the parts ended up; `--shot` saves
pictures; `--headless` runs with no window; `--last-failure` prints the
record of the last run that failed in the viewer).
Procedures and the add/edit-step workflow for agents: `AGENTS.md`.

## Layout

- `viewer/` — the page. `app.js` scene + UI; `planner.js` the PURE planning
  layer (commands → joint paths, collision checks, pose policies — node-
  testable, no three.js); `cell-host.js` animates planned paths and moves
  scene objects; `ik.js` FK/IK (5-DOF free-spin + TCP); `collision.js`
  `mj-world.js` + `boxify.js` + `stl.js` the geometry/physics backend
  (MuJoCo wasm, REQUIRED via npm; cavity-preserving box decomposition);
  `film.js` how material that arrives looks (a liquid that rises
  in place) and recording the page frame by frame;
  `capsules.js` gives the arm, flange stack and tool their real shapes
  (mesh pieces, collided as convex hulls in MuJoCo) and a fallback capsule each; `cell.d.ts` the step API
  types. Collision, touch, corridor heights, measurements and gravity
  settling all derive from the one MuJoCo model.
  With no server behind the page (an artifact): `share.js` (the entry)
  with `page-store.js` + `page-fs.js` (the pack and the page's changes
  over it), `zip.js` (`.microfactory` files in the page),
  `page-engine.js` (what `serve.py` answers, answered in the page — keep
  the two alike: `test/page-engine.test.mjs`) and `engine-bridge.js`
  (the page's fetch, handed to that engine).
- `cell_fr3/` — the design of the cell, i.e. the robot an application runs
  on: `robot.json` (arm + mount, table, guard, flange stack, cameras, IO),
  `meshes/` (flange stack), `arm/` (FR3 link meshes; the kinematic
  chain constants live in `ik.js`), `hardware.md` (the tools there are to
  solve a job with: the specifications of the arm, the wrist camera, the
  grippers, the vacuum and the printer — written to make a solution
  easier to find, never as limits) and `kit/` — the robot's standard
  equipment, COPIED into every new application made on it: the basic
  grippers and the tool rack they stand in (`kit.json` lists them and
  where the stands are). To change what new applications start with,
  change `kit/`; an existing application is not affected. Knows nothing
  about the job.
- `applications/<name>/` — an application: one job and its environment, one
  folder that can be copied, saved and shared. An application is its
  owner's work and stays OUT of the repository: `.gitignore` ignores
  everything in `applications/` except `demo-application`, the one the
  project ships with. The page beside a chat still shows them all (the
  live build reads the folder, not git); to keep one, Export it or make
  its folder a repository of its own. `application.json` is the
  small manifest (format, name, description, robot, its `grippers` and
  `items`, `mounted_tool`, and the ONE `loop`: a name and ordered steps);
  `layout.json` is what stands where (fixtures, parts, tool rack — poses in
  the table frame, z up, metres); `grippers/<id>/` and `items/<id>/` hold a
  description (`gripper.json` / `item.json`) with its meshes beside it;
  `robots/<robot>.json` what was taught on one robot; `print/` the STEP
  sources (and, for parts designed here, the `<part>.model.py` — a
  build123d model — that `scripts/model-step.mjs` builds the STEP from;
  the CAD tools install themselves into `.cad/` the first time a part is
  modelled, never at setup); `notes/` the agent's notes; `materials/` what the user gave for the job.
  An item is described ONCE in `items/` and placed as often as needed in
  the layout — never repeat a mesh, mass or `mesh_source` in a placement.
  It names the robot it is set up on and can be moved to another: keep
  robot facts OUT of it (no arm, IO definitions; joint values only in
  `robots/`). `viewer/cell-data.js` puts the files together and composes
  robot + application into the one cell the planner and physics see
  ("cell.json" in older comments means this composed cell), checking the
  robot can run it. The viewer's steps dock shows the loop and saves its
  order when steps are dragged; each row runs its step alone, **Run loop**
  runs them back to back (later steps start where the previous one ended,
  not at their own `entry`). **Export** / **Import** pack and unpack the
  whole folder as one `<name>-<date>-<time>.microfactory` file, named by
  when it was saved (`viewer/appfiles.py`).
  Format details: AGENTS.md, "The application folder".
- `applications/<name>/steps/<step>.ts` — a step is ONE file: it exports
  `name`, `tool`, `entry` and the default async function, and imports the
  cell API as `from 'microfactory'` (never by a relative path).
- `guides/` — the cell has ONE engineer, the agent the user talks to
  (`guides/agent.md`: who it is here, how it works), and a guide for each
  kind of work (`planning.md`, `geometry.md`, `steps.md`, `buying.md`,
  `costing.md`), read before starting work of that kind; `methods.md` is
  the list of ways a step can be done (finding parts and wires, insertion,
  screwing, inspection) — tools to find a solution with, not limits. To change how a
  kind of work is done, edit its guide.
- `recipes/` — step-by-step guides for writing steps (suction pick &
  place, holder insertion). Follow the matching recipe before writing a
  new step; when a new motion pattern stabilizes, add a recipe for it.

## Use the tools the project already has

The project has chosen its tools, and each does its whole job:
**MuJoCo** — every question of shape against shape: collision, contact,
distance, clearance, the arm against itself, settling, touch; **build123d**
— all CAD; **three.js** — drawing; the planner in `planner.js` — motion.

- Before writing any mechanism, ask whether one of these already does it,
  and use that. Do NOT write a second, hand-made version beside it — no
  home-made distance or intersection arithmetic, no stand-in shapes
  (capsules, spheres, bounding boxes) where the engine can be given the
  real shape, no private checker for something the engine can be asked.
- When an existing tool seems not to cover a need, first look for the way
  it does (its options, its other calls, its documentation) and measure
  it. A new mechanism or dependency is the last resort, and is proposed
  to the user with the reason — not slipped in.
- Shapes are MuJoCo's throughout: the arm, flange stack and tools are
  their mesh pieces as convex meshes; a part modelled here brings its own
  convex pieces (`collision` in its model → `collision_pieces`); the
  guard's ceiling is a slab in the model; one model holds every tool.
  What is left from before: a part with no pieces (CAD from outside) is
  cut into boxes from its mesh (`boxify.js`) — give it pieces when it
  matters, do not copy the box cutter as a pattern.

## Step-authoring rules

- **Suction grasps are always parallel to the surface**: cup face parallel
  to the part face, approach and retreat along the surface normal. Use
  `ctx.h.suctionGrasp(item, standoff)` — do not hand-build grasp poses.
  The controlled frame for a vacuum tool is the CUP LIP frame from
  the gripper's `gripper.json` (`vacuum.lip_centre_flange_m` / `lip_normal_flange`) — the
  rcup16's cup is bent ~25° off the flange axis, so the flange axis is
  never the cup axis.
- **The wrist camera stays parallel to the breadboard while picking** when
  possible: `suctionGrasp`'s default spin levels the oak camera (level
  horizon, image looking down), tie-broken toward the collision-safe lean.
  Pass `lean: [x, y]` only when a layout forces a specific lean direction.
- Steps state intent; the host plans. Use `transitTip` for transfers
  (it picks the fastest collision-free candidate); explicit `moveTip` /
  `moveTipBy` only near contact, with a slow `speed` (m/s, e.g. 0.03).
- Deliberate contact needs `ignore: [ids]`; the error message names the id
  to add. Never ignore more than the move actually touches.
- Place by aligning the HELD PART (`cell.heldInTip()`), never the cup: the
  grasp spin follows the camera policy, so the part hangs at an arbitrary
  rotation under the cup. Place onto `item.topCenter` (measured geometry),
  never onto a fixture origin — origins are CAD datums.
- **Measure geometry, never assume it.** Three bugs came from shortcuts
  that each passed a numeric check while physically wrong: CAD origins
  (datums outside the working geometry), frame-axis labels (x may be the
  short edge on one part, the long edge on another), and PCA (tilts with
  interior features — the case's PCA sits 9° off its true edge). Use the
  measured helpers: `topCenter`, `topLongAxis`, `heldFootprintAzimuth`,
  `suctionGrasp`; alignment means OUTLINE edges (`footprintAzimuth`,
  min-area rectangle, in planner.js — regression-tested).
- **Name the method the real robot would use, where it is not obvious.**
  This project makes the simulation; the real robot's program is made by
  another system. Where the simulation does simply what the real robot
  does another way — a tight insertion is force-guided there — pass the
  command's `real` option (`{ use: 'force-guided insertion', why: '…' }`):
  the viewer shows that one phrase under the robot while THAT command
  runs (so the action gets a command of its own — split the move), and
  `run-step.mjs` lists it. Only
  what an average robotics engineer would not take for granted: no notes
  about finding parts, calibration, sensing a touch or checking a grip.
  Methods: `guides/methods.md`; the rule: `guides/steps.md`, "Sim and
  real".
- Every step declares `entry` (a safe standalone start pose, tool down,
  clear of the rack) and types itself against `viewer/cell.d.ts`.
- `speed` is TIP speed in m/s (default 1.0 = full); joint limits are
  enforced on top.

## What physics is for

Simulate only what is meaningful to SEE: a released part dropping and
coming to rest, a part pushed by hand, a touch descent stopping on
something. Do not simulate fine fits whose contacts add nothing to the
picture — a screw standing in its hole in the feeder disc, a pin in a
bore. Place those from measured geometry (hole axis, hole bottom) and
leave them there. The collision model is boxes, so a round shank in a
round hole has no honest rest pose anyway; do not tune the physics to
make such a fit settle.

## After any change to viewer/, a robot or an application

Run `./scripts/check.sh` (types, the motion tests, and every
application's loop run without the viewer — `test/loops.test.mjs`) and
rerun the pick-place step in the viewer before calling the change done
(`node scripts/run-step.mjs <application> <step> --shot` does that and
shows the result). The motion
tests encode the rules above plus the regressions already caught once
(J6 reversals, yaw dumped into a final move, camera level, cup parallel) —
when a new motion bug is fixed, ADD AN ASSERTION for it there. New motion
behaviour belongs in `viewer/planner.js` (pure, testable), not in
`cell-host.js` (animation and scene only).
