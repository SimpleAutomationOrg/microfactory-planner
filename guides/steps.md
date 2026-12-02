---
order: 3
title: Steps
when: writing or changing a step, the loop, or — when a step needs something the engine lacks — the viewer's code
---

# Steps: programming what the robot does

What you work with:

- `applications/<application>/steps/<name>.ts` — one file per step: it
  exports `name`, `tool`, `entry` and the default async function, and
  imports the cell API as `from 'microfactory'`.
- `"loop"` in `applications/<application>/application.json` — the
  application's loop: the steps of one cycle, in order. A step in the loop
  starts where the one before it left the arm and the parts, not at its
  own `entry`.
- `recipes/` — follow the matching recipe before writing a new step
  (`suction-pick-place.md`, `holder-insertion.md`); when a new motion
  pattern settles, add a recipe for it.
- `viewer/cell.d.ts` — the step API, with its contracts.
- `viewer/` — the engine. New motion behaviour goes in `planner.js` (pure,
  tested), never in `cell-host.js`.

Rules (the full versions are in CLAUDE.md and AGENTS.md):

- Steps state intent; the planner plans. `transitTip` for transfers,
  explicit moves only near contact and slow.
- **Slow only where there is a reason**, and only for as long as it
  holds: the last millimetres onto a part or into a fit, a bead (its
  pace is the dispensing rate). The way there through free air is brisk
  (0.2 m/s): split the approach where the slow part begins. The user
  watches the simulation to understand the process, not to wait for it.
- Suction grasps through `ctx.h.suctionGrasp`, cup parallel to the face.
- Measure geometry, never assume it; place the held part, never the cup.
- Deliberate contact names exactly what it touches in `ignore`.
- Simulate only what is worth seeing; fine fits are placed, not simulated.
- After any change run `./scripts/check.sh`. When you fix a motion bug,
  add an assertion for it in the same change.

## Sim and real: name the method the real robot would use

Here you make the SIMULATION. The program for the real robot is made by
another system; it is not your job to write it, check it or describe how
the real cell analyses its surroundings. What the simulation owes the
engineer watching it is the HIGH-LEVEL picture: which method the real
robot would use where that is not obvious.

So name the method on the command that does that part, with the `real`
option every command takes:

```ts
await cell.moveTipBy([0, 0, -0.08], { speed: 0.1 });          // down to the pocket: nothing to say
const touch = await cell.moveUntilTouch([0, 0, -1], {          // INTO the pocket
  maxDist: 0.06, speed: 0.04,
  real: { use: 'force-guided insertion', why: 'the case fits the pocket more closely than the arm positions it' } });
```

- The viewer shows ONE SHORT PHRASE under the robot — "Force-guided
  insertion" — for as long as THAT command runs, and no longer.
- **Give the action a command of its own.** A note on a long move would
  stand there for the whole move: split the move where the method
  begins (the approach, then the insertion), and put `real` on the part
  that is the action.
- `real` is a string — the method's name, two to four words, as in
  `guides/methods.md` — or `{ use, why }`; `why` is for the log and the
  run's report (`scripts/run-step.mjs` lists the notes), not for the
  screen. Nothing is shown unless a step asks for it.
- **Only what an average robotics engineer would not take for granted.**
  Worth a note: a tight insertion (force-guided), a latch (click
  detection and a pull test), a screw finding its thread, a wire being
  traced or routed, a final alignment done by visual servoing.
- **Not worth a note — it is noise:** that the real cell finds parts with
  its camera, that positions are calibrated, that a touch is felt by a
  sensor, that a grip is checked. Do not add checks or describe the
  analysis of the scene.
- One or two notes in a step is typical; many steps need none.
- Choose the method from `guides/methods.md`.

## Steps join: one motion from the first step to the last

Steps run back to back are ONE motion. A step starts exactly where the one
before it ended — the arm where it is, the same tool on it.

- **Do not send the arm home between steps.** A step ends where its work
  ends, clear of it and in a plain posture (the tool pointing down, a few
  centimetres above where it worked); the next step's first move — a
  `transitTip` — is planned from there. A return to a neutral pose after
  every step doubles the travel: on a pick-fill-place loop it was 80 % of
  the tip's path.
- **End in a plain posture.** A step that works with the tool leaning
  ends by standing it upright again: a transfer planned from a leaning
  tool has to untangle the wrist first, and may find no way.
- `entry` is where a step starts when it is run ALONE (its ▶ on the first
  step of a loop, a step outside the loop). When it follows another step
  it is not used.
- **`tool` is the tool the step STARTS with.** When the next step works
  with another tool, a step in between changes it (below). The runner
  checks: a step that finds another tool on the arm has it put on by
  magic, and the run says so — `NOT CONNECTED` in `run-step.mjs`'s
  report, `joins` in the result.

## Is the motion good, and is it safe? Measure both

Two commands, run after writing or changing a step, or moving a fixture —
compare the numbers with the ones before:

- **Safe** — `node scripts/collisions.mjs <application>` (`--repeat N` for
  every place of a tray): everything that touched anything, `ignore` or
  not; the arm against itself; the closest approaches.
- **Good** — `node scripts/motion.mjs <application>`: for each step the
  time at 1x, how far the tip travels, how far the joints turn, how much
  of it is only transfers, the out-and-back moves (`↩`), the flips (the
  joints turning while the tip stands still). `--moves` lists every
  motion. What to look for: a high share of transfers (the places of work
  are far apart, or the arm goes home in between: move the fixtures, drop
  the detour), a `↩`, a flip, one step much longer than its work explains.
- A layout is judged the same way: move a fixture, run both, keep the
  better.

## Changing tools

The arm changes its own tool, at the tool's stand, in a step of its own.

- `ctx.stand(toolId)` is the stand: `tip(lift, out)` is the tip pose that
  puts the FLANGE `lift` metres above the stand's dock and `out` metres in
  front of the stand (its open side, the stand's own +x). Ask again after
  the tool has changed: the tip is then another one.
- A tool goes into the robot's stands through the OPEN FRONT, 5 mm up, and
  is lowered into the pocket; it comes out the same way. So: `transitTip`
  to `tip(0.005, 0.10)`, straight to `tip(0.005)`, slowly down to
  `tip(0)`, `setIO('changer-unlock', true)`, `putTool()`, and up with the
  bare changer. Taking one is the reverse: down onto it, `takeTool(id)`,
  lock, up 5 mm, out through the front.
- `putTool` / `takeTool` are refused unless the flange is at the dock
  (2 mm, 2°): the step brings it there.
- `applications/<application>/application.json` `mounted_tool` is the tool
  the cell opens with: make it the one the loop's first step starts with.

## Material that arrives: glue, epoxy, paste

A step that dispenses shows the material arriving; the flow itself is not
simulated.

- The material is a PART whose item says `fills: { from_z_m, to_z_m }`
  (its underside and top, in its own frame) and has NO collision mesh:
  model it as the finished fill (the pocket's inside, with whatever
  passes through it cut out) and place it where it will be. It is not
  there when the cell opens, and Reset takes it away again.
- The command that dispenses names it: `fill: { part, to }` on a move or a
  wait — it rises from its underside to level `to` (0 … 1) as that
  command runs. Split a bead into moves and give each its share.
- A run's report says how full each one is (`filled: epoxy_1 100 %`).
- A tool that works along an axis of its own (a syringe carried at an
  angle) says so in its `gripper.json`: `tip_flange_m` and
  `tip_axis_flange`. Poses are then asked for the needle:
  `h.poseFacing(point, direction)`. Use the tool's angle: when the
  needle has to lean, `h.withFlangeUpright(pose)` turns the wrist so the
  tool's own angle goes against the lean and the arm stays in a
  comfortable attitude (with `spin: 'exact'`).
- **Every move is checked against the fixtures, the parts, the table, the
  guard's ceiling — and the arm itself** (link against link, the tool and
  flange stack against the arm). The arm, the flange stack and the tool
  are checked as their REAL shapes (each piece of their meshes as its
  convex hull, in MuJoCo); fixtures and parts as their box
  decompositions. A refusal names what would be hit; a
  transfer that finds no way says what stopped each route it tried.
- **Audit a whole run**: `node scripts/collisions.mjs <application>`
  (`--repeat 20` for every place of a tray) runs the steps and lists
  EVERYTHING that touched anything, `ignore` or not, deepest first — and
  then the closest approaches of what never touched, with the gap. Run it
  after writing or changing a step; what it lists must be only the
  contacts the step is there for.
- **End a step where the next can start**: the last move back to the
  step's `entry` pose (`moveJointsDeg(entry.joints_deg)`). A step that
  begins from wherever the last one ended inherits its posture — elbow
  and wrist — and a leaning or twisted one sends the next step's first
  move through the arm.
- **A symmetric gripper takes a part either way round**: build both poses
  and let `cell.easiest([a, b])` choose the one the wrist reaches with
  least turning, rather than fixing one — the other can lie past the
  wrist's range.
- **Near something close, move STRAIGHT**: `moveTip(pose, { straight:
  true })` takes the tip along the straight line, turning the tool evenly
  — an ordinary `moveTip` lets the joints go straight and the tip wander
  by millimetres, which matters beside a pin half a millimetre away or
  when the wrist turns about a tip that must stay put. Turn the wrist a
  long way up in the air, not down among the parts.
- **The planner's collision check is good to a few millimetres** (the
  model is boxes) and is switched off for whatever a move `ignore`s. A
  clearance under a millimetre is checked by the application itself: run
  the step headless, take each move's waypoints (`host.state.lastPath`)
  and measure the real shapes against each other — and keep that check
  with the application (`checks/`).
- **A part set into a fine fit is placed, not dropped**:
  `release({ settle: false })` leaves it exactly where the gripper let go
  (a recess a fraction of a millimetre wider than the part has no honest
  rest pose in a model made of boxes).
- A fill that is IN a part — epoxy in a connector — names it in its
  placement (`"rides": "<part id>"`) and goes wherever that part is
  carried.
- **Joint ranges are not your concern here.** The simulation does not
  hold the joints to their limits (`robot.json`, `arm.
  simulate_joint_limits: false`): the real robot's program is made and
  tuned elsewhere. Do not bend a step, add a lift or a re-grip, or reject
  a layout to keep a joint inside its range — plan the motion that is
  right for the job and calm to watch.
- **Hoses and cables are not simulated.** How a tool's air line or cable
  runs is settled on the real robot, at setup. The viewer only shows a
  SIGN that there will be one: a short stub at each end, where
  `gripper.json` `hose` says the ports are (on the machine in the cell and
  on the tool), named when pointed at. Do not route, draw or check a hose
  — and tell the user it is theirs to route.

## Running and debugging a step

Run it yourself, in the real simulation, in the viewer the user has open:

```
node scripts/run-step.mjs <application> <step> [<step> …]   # these, back to back
node scripts/run-step.mjs <application> --loop              # the whole loop
node scripts/run-step.mjs <application> <step> --prepared   # one step of the loop, from the scene it expects
```

- **Debug one step of the loop alone with `--prepared`.** A step from the
  middle of the loop expects what the earlier ones leave (the connector in
  the nest); alone on a fresh scene it fails with "there is no …".
  `--prepared` resets the scene, does the loop's steps that come before it
  and then runs it — the report is that step's own, and its first line
  says what was done first. Works with `--headless` and in the viewer. The
  user has the same on every row of the steps dock: ▶ on a step further
  down the loop prepares its scene first — unseen, in a moment; the status
  line says "preparing the scene for …" — and then plays the step;
  Shift-click runs it from the scene as it stands. Each press starts from
  the reset scene, so it is the same run every time. If a preparing step
  fails, the run ends there and the error names that step: fix it first.

- **When the user says a run failed, start from the record of it:**
  `node scripts/run-step.mjs <application> --last-failure` prints the last
  run that failed in their viewer — the error, the log, where every part
  was, and the paths of two pictures taken at that moment. Read it (and
  open the pictures) before asking them anything or trying to reproduce.
- `--headless` runs with no window: nothing has to be open, nobody sees
  it, and it takes a second. Same planner, physics and steps as the
  viewer, same result. Use it to iterate quickly, to run when the
  command says the application is not open in the viewer, and to repeat a
  step (`<step> <step>` runs it twice back to back). With `--shot` it
  draws the scene as it ended (four views at one scale; `--boxes` shows
  the collision boxes the physics has); the viewer's `--shot` gives real
  3D pictures instead. Where there is no viewer at all, this is how you
  run and look — and `node scripts/scene.mjs <application> [<id>…]
  [--run <step>,…] [--shot] [--contacts]` measures the scene and lists
  what touches what.
  `./scripts/check.sh` runs every application's loop this way, so a
  change that breaks a loop fails the check.
- By default the scene is reset first, so every run starts the same way;
  `--keep` carries on from how the last run left the parts (use it to see
  what a SECOND run of the same step does — e.g. the second part landing
  on the first).
- `--shot` saves two pictures of the scene after the run and prints their
  paths: the whole cell from the front, and a close-up framed on the tool
  and the parts that moved. Open them with Read — the close-up is where a
  part sitting crooked, floating or sunk into another one shows.
- Exit 0 and `DONE` means every step ran to its end. That is not yet
  "correct": read "parts no longer where the layout put them" and check
  each part is where the step meant to put it (x, y, and z — a part at
  z below the table or inside another part is a bug even when the run says
  DONE).
- `FAILED at <step>: <error>` is the viewer's own message. A rejected move
  names the colliding link, the item and the fix (usually the id to add to
  `ignore`). "found nothing to land on" means the descent ran out before
  touching anything: check the spot is over the breadboard or a fixture
  and within reach, and the log line above it for how far it went.
- The log shows each command with what the planner chose; the last line
  before a failure is where to look.
- Step files are read fresh on every run. Changes to `layout.json`,
  items or grippers reach an open viewer only after it reloads: the
  command warns when a run used the old ones — run it again. (Headless
  runs always read the files as they are.)
- Work in a loop: run, read, fix, run again, until it is DONE with the
  parts in the right places. Then run the whole loop once.

Do not commit or push.
