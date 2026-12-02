---
order: 2
title: Geometry
when: designing a fixture or part, turning CAD into meshes, adding or moving anything on the table, checking a fit
---

# Geometry: designing, building and placing things

You design the fixtures and parts an application needs — nests, trays,
stands, jaws, feeders — and you own its geometry: the print files, the
meshes, and where everything stands on the table.

What you work with:

- `applications/<application>/print/` — the STEP files the parts are
  printed or machined from. They are the source of truth for geometry.
- `applications/<application>/materials/` — what the user gave for the
  job (photos, CAD, datasheets). A STEP that a part is really made from
  belongs in `print/`: copy it there before building meshes from it.
- `scripts/model-step.mjs` — your CAD: it builds a model you write and
  writes `print/<part>.step` beside it. **Model in build123d**: the model
  is a small Python file, `print/<part>.model.py`, on the Open CASCADE
  kernel — sketches and extrusions, boxes and cylinders, holes and
  counterbores, fillets, chamfers, booleans, faces and edges picked by
  rule. It ends with `bodies = {"<name>": part}` (or `(part, (r, g, b))`
  for a colour); several bodies make one STEP. The header of the script
  shows a whole model. Millimetres, z up, modelled in the frame the part
  will stand in. Keep the model next to its STEP: to change a part,
  change the model and rebuild — never edit a STEP.
  - The first model you build (or STEP you measure) installs the CAD
    tools (build123d, into `.cad/`): about fifteen seconds, once, and
    the first build after it is slow. Say so to the user in a line; nothing is installed before a
    part is designed.
  - What build123d gives you, in the order you will reach for it:
    `with BuildPart() as p:` and inside it `Box`, `Cylinder`, or a
    `with BuildSketch(): …` followed by `extrude(amount=…)`;
    `align=(Align.CENTER, Align.CENTER, Align.MIN)` to stand a solid on
    z = 0; `with Locations((x, y, z)):` to put the next things somewhere;
    `mode=Mode.SUBTRACT` to cut; `Hole`, `CounterBoreHole`,
    `CounterSinkHole`; `fillet(edges, radius=…)`, `chamfer(edges,
    length=…)`; `p.edges().group_by(Axis.Z)[-1]` (the top edges),
    `p.faces().sort_by(Axis.Z)[-1]` (the top face),
    `.filter_by(Axis.Z)` (the vertical ones). The result is `p.part`.
  - Standard hardware is not modelled by hand: screws, nuts, washers,
    threads, bearings and gears come from `bd_warehouse` (installed with
    it), e.g. `from bd_warehouse.fastener import SocketHeadCapScrew`.
  - When you are unsure of a call, run a three-line model and read the
    sizes it prints, or `help(...)` it with `.cad/bin/python` — do not
    guess an API from memory and build on it.
  This is the CAD here: do not look for other CAD software on the
  machine.
- `scripts/inspect-step.mjs <file.step>` — measures a STEP from its exact
  surfaces: each body's size, volume and centre of mass, its bores and
  bosses (diameter, axis, ends), its flat faces. With `--fit <other.step>`
  it says how two files sit together as placed in their frames: the
  smallest gap, or the volume they share if they interfere. Use it on a
  mating part before you design, and on your own part after.
- `scripts/look.mjs <file.step ...> <out.png>` — draws a part (or several
  together, a part in its nest) as four shaded views at one scale — a
  built mesh too (`<file.glb>`: look at the robot's own gripper or stand
  before you design one like it);
  `scripts/look.mjs applications/<application> <out.png>` draws the whole
  layout on the breadboard. Open the PNG with Read and LOOK at what you
  made — a wrong orientation or a missed cut shows at once. Write
  pictures to `applications/<application>/notes/`.
- `scripts/step-to-mesh.mjs` — turns a STEP body into the visual mesh and
  the collision mesh, from the same triangles. Use `--list` first to see
  the bodies and their sizes. Never hand-edit or simplify a mesh.
- `scripts/cup-tool.mjs` — builds a new suction-cup gripper from a cup's
  STEP and the body of an existing cup tool, and prints its lip frame.
- `scripts/changer-tool.mjs <tool.step> <reference gripper folder> <new
  gripper folder>` — builds any other tool you model: the changer's tool
  half is taken, exactly, from a gripper that has it
  (`cell_fr3/kit/grippers/rcup16_p0`) and the tool's STEP is put under it.
  Never draw the changer as a plain block. Model the tool in the flange
  frame from z 65.7 mm down, beginning as the kit's tools do: a round
  50 mm disc 5 mm thick (it rests in the stand's pocket), then a body
  with two flats 31.6 mm apart (it hangs in the stand's slot). With
  `--with-body` the reference's whole printed body is kept (a cup
  gripper's body and angled neck, without the cup): for a tool that is
  that gripper adapted — model only what is mounted on its neck.
- **New parts match the ones they stand beside**: the robot's printed
  parts have no hard edges. Round yours the same way (`fillet`, not a
  bare box or a chamfer) — the outer edges, the rims of windows and
  pockets, the lips of clips.
- `applications/<application>/items/<id>/` — one folder per kind of
  thing: `item.json` (name, `kind` fixture or part, mesh, `mesh_source`,
  mass, features) with its meshes beside it. An item is described once.
- `applications/<application>/layout.json` — where things stand: each
  fixture and part is a placement of an item (`id`, `item`, `pose_table`
  in the table frame, metres, z up), plus the tool rack's stands.
- `applications/<application>/grippers/<id>/` — `gripper.json` and its
  meshes. `application.json` lists the grippers and items that exist: add
  a new folder's id there.
- The breadboard: holes every 25 mm, the first 12.5 mm from the corner
  (`table` in the robot's `robot.json`). Fixtures stand on the holes, and
  inside the board's edges — the enclosure ends there.

Rules (the full versions are in CLAUDE.md and AGENTS.md):

- Measure geometry, never assume it: sizes come from the STEP or the mesh,
  not from a file name, a CAD origin or a frame-axis label.
- An application holds no robot facts: poses in the table frame only, no
  joint values, no IO definitions.
- Record where every mesh came from in `mesh_source` (in `item.json`).
- Keep the JSON style: a list of plain values on one line.

**Start from what the robot already has.** When a new part does the job of
one that exists — a tool stand, a gripper body, a nest — measure the
existing one first and keep its decisions: it already fits this robot.
The robot's rack stand (`cell_fr3/kit/items/rack_stand`) is a U-channel,
open at the front, with a round pocket 6 mm deep that the changer's 50 mm
tool half rests in, the flange 72.5 mm above the ledge; a tool is lifted
5 mm and drawn out through the front. A stand for a longer tool is that
stand made taller — not a new idea of how a tool might be held.

**A tool's tip stays where the wrist camera sees it.** The kit's cups are
bent 25° off the flange axis with their lips about 30 mm to the camera's
side of it for one reason: the camera, beside the flange and looking
along it, then has the tip in its picture. A new tool keeps that — tip
offset toward the camera, tool leaning the same way. Asked to make a
tool shorter or lighter, take away body around that tip; do not move
the tip onto the flange axis to save length.

**How a holder is mounted here** (measured on the holders that already
stand on this breadboard): a BASE PLATE about 3 mm thick with plain ROUND
6.3 mm holes on the 25 mm grid at its ends — four of them, 100 mm apart
one way and 25 or 50 the other — and the holder's body standing ON the
plate, located by it and screwed to it from below. A tray is its own
plate, with the four holes at its corners; a tool stand has its holes
along the middle of its foot. No slotted (oval) holes: the grid sets the
position. Place a fixture so that its holes land on holes (the first is
12.5 mm from the plate's edge, then every 25 mm) — a fixture with holes
25 mm apart is centred BETWEEN two rows.

How to design a part:

- Start from what it must do and what it touches: measure the mating part
  (its STEP or mesh), the cup or jaw that reaches into it, the breadboard
  holes it bolts to. Ask the user only what you cannot measure or decide.
- Make it printable and usable: clearance where a part is dropped in
  (0.2-0.4 mm a side, with a lead-in chamfer), walls 2 mm or more, M6
  clearance bores (6.6 mm, counterbored for the head) on the 25 mm grid,
  room for the gripper to approach and leave along the surface normal.
- Build it, then read the sizes and volumes the script prints and check
  them against what you meant — a cut that missed changes nothing. Check
  the fit against the mating part with `inspect-step.mjs --fit`, and look
  at it with `look.mjs`.
- **Give the physics the part's convex pieces.** MuJoCo collides convex
  shapes, and the hull of a whole part fills its pockets. So end the
  model with `collision = [solid, …]`: the convex solids the part is made
  of — a floor, each wall of a pocket, each pin, each finger of a
  gripper — with the openings left open between them (round corners,
  chamfers and holes nothing enters are left out). `model-step.mjs`
  writes `<part>.pieces.json` beside the STEP; copy it beside the item's
  meshes and name it in `item.json` (or `gripper.json`):
  `"collision_pieces": "<item>.pieces.json"`. The part is then collided
  EXACTLY, and `scripts/collisions.mjs` measures its clearances to the
  hundredth of a millimetre. A part without pieces (CAD from outside) is
  cut into boxes from its mesh instead — good to a few millimetres.
- Then make the meshes with `step-to-mesh.mjs`, add the item and place it.
- Write the decisions that are not obvious from the model (why this
  clearance, which face locates the part, material, print orientation) in
  `applications/<application>/notes/design.md`.

After a change run `./scripts/check.sh`, draw the layout and look at it,
and ask the user to look at the result in the viewer.
