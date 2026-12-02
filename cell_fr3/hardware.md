# The hardware of this robot (cell_fr3)

The job is to FIND A SOLUTION for what the user wants the cell to do.
This file is the list of TOOLS there are to do it with — the arm, the
camera, the grippers, the vacuum, the printer, and whatever can be bought
— written down so that a solution is easier to find. It is not a list of
limits, and nothing in it is a reason to say a thing cannot be done.

Whether a particular pose is reached, a part is seen or a grasp holds is
not decided from a table: it is TESTED for the task at hand
(`scripts/scene.mjs`, `scripts/run-step.mjs --headless`,
`scripts/shot.mjs`). When something does not work as first tried, find
the way that does — another approach direction, a tilted tool or camera,
a part turned or raised on a fixture, a look from the side, two pictures
instead of one, a different vacuum setting, something new printed or
bought for the job ("Making parts" and "What may be spent on a setup",
below).

The exact numbers the planner uses live in `robot.json` (arm mount, table,
guard, flange stack, cameras, IO) and in each gripper's `gripper.json`;
where they disagree with this file, the JSON is right.

Each figure says where it comes from: **design** (how this cell is laid
out and built, in the JSON) or **maker** (the manufacturer's
documentation). What nobody has written down yet is listed at the end.

## Everything can be moved, except the arm

The layout is easy to change: fixtures bolt to the breadboard and go
wherever the job is best served. That includes what is already there —
the tool rack and its stands, nests, trays, feeders, a machine standing in
the cell — and the tools themselves (a different stand, a taller one, a
gripper redesigned). Do not plan around where something happens to stand
now: put the work where the arm does it most comfortably, then move the
rest to suit. The ONE fixed thing is where the arm is mounted.

## Table and guard

| | | |
|---|---|---|
| Breadboard | 900 x 600 mm; table frame x 0.3 … 1.2 m, y 0 … 0.6 m, top at z 0 | design |
| Holes | 25 mm pitch, first hole 12.5 mm from the edge | design |
| Guard | x 0.3 … 1.2, y 0 … 0.6, z 0 … 0.65 m; the planner enforces the ceiling | design |
| Arm base | x 0.750, y 0.525, turned −22.7° about z | design |
| Tool rack (kit) | four stands at x 1.1375 m, y 0.375 … 0.5625 m, 62.5 mm apart, dock 176.5 mm above the table | `kit/kit.json` |

## Arm

Fairino FR3, six joints.

| | | |
|---|---|---|
| Shoulder axis above the base | 140 mm | maker (URDF) |
| Upper arm / forearm | 280 mm / 240 mm | maker (URDF) |
| Wrist offsets | 102 mm, 102 mm, then 100 mm to the flange face | maker (URDF) |
| Joint limits | J1 ±175°, J2 −265 … +85°, J3 ±162°, J4 −265 … +85°, J5 ±175°, J6 ±175° | maker (URDF), `viewer/ik.js` |

The SIMULATION does not hold the joints to these ranges
(`robot.json`, `arm.simulate_joint_limits: false`): plan what the cell
should do; fitting the motion into the joints' ranges is done on the real
robot's side.

## Flange stack

In order from the arm: a 6-axis force/torque sensor (75 mm) with its
flange plate and the camera bracket; an adapter plate; the tool changer,
robot side (50 mm interface); the wrist camera on the bracket. With no
tool, the changer's piston tip is 65.4 mm from the flange face.

## Wrist camera

Luxonis OAK-D Pro PoE, auto-focus variant (`oak-left` in `robot.json`):
a colour camera in the middle, a stereo pair of mono cameras either side
of it, an infrared dot projector and an infrared flood light.

Mounted on the flange, looking along the flange's +z (along the tool);
the picture's long side lies along the flange's y axis.

| | Colour | Stereo left / right | |
|---|---|---|---|
| Sensor | Sony IMX378, 1/2.3", rolling shutter | OmniVision OV9282, 1/4", global shutter, mono | maker |
| Picture | 4056 x 3040 | 1280 x 800 | maker |
| Focus | auto | fixed | maker |
| Field of view | 66° x 54°, 78° diagonal | 80° x 55°, 89.5° diagonal | maker |
| Focal length, pixels | 3123 | 763 | from the field of view |
| Position on the flange (x, y, z) | 71, 0, 36 mm | 71, −37.5, 35.5 / 71, 37.5, 35.5 mm | design |

Seen at a distance d, camera square to the surface: colour 1.30 d wide,
0.97 d high, one pixel d / 3123; mono 1.68 d wide, 1.05 d high, one pixel
d / 763.

Maker's figures for the rest:

| | |
|---|---|
| Stereo baseline | 75 mm |
| Depth, best range | 0.8 … 12 m |
| Depth, nearest | about 0.8 m at 800p; about 0.4 m at 800p with extended disparity, or at 400p; about 0.2 m at 400p with extended disparity |
| Depth error (800p) | under 2 % below 4 m, under 4 % at 4 … 7 m, under 6 % at 7 … 10 m |
| Dot projector | 940 nm, 4700 dots, lit field 78° x 61°, up to 1 W, off by default |
| Flood light | infrared, up to 1 W, off by default |
| Stereo filters | pass visible light and 940 nm |
| IMU | BNO086, 9-axis |
| Processor | RVC2: 4 TOPS, 1.4 for neural networks; H.264 / H.265 / MJPEG at 4K 30 fps or 1080p 60 fps |
| Connection | 1 Gbit Ethernet with power over it, M12 8-pin X-coded; M8 8-pin for trigger, strobe, USB 2 |
| Power | 3 … 3.5 W, plus up to 1 W each for the network, the projector and the flood light, 0.5 W each for depth and encoding |
| Protection, temperature | IP65; −20 … 50 °C |

## Grippers

Every tool is carried on the tool changer and stands in the rack when not
in use. A new application starts with these four (the kit, `kit/`); all
figures measured, from each `gripper.json`:

| Id | What | Lip or nose | Tip from the flange face |
|---|---|---|---|
| `rcup6_p0` | small suction cup | lip 6 mm, bore 2 mm | 154 mm |
| `rcup16_p0` | medium suction cup | lip 16.2 mm, bore 7.8 mm | 156 mm |
| `bigcup_p0` | big suction cup (DP40) | lip 40 mm, bore 38.7 mm | 165 mm |
| `screwdriver_p0` | vacuum screwdriver, Feetech STS3032 servo | nose 8.4 mm across, bore 4.2 mm | 156 mm |

The three cups are bent 25° off the flange axis, their lips 23 … 29 mm
to the side of it — the side the wrist camera is on, so that the lip is
in its picture; the screwdriver's nose is on the flange axis.

## What the robot offers a tool

| | In `robot.json` `io` |
|---|---|
| a vacuum line with a "part is held" switch | `vacuum`, `vacuum-held` |
| a second vacuum line, no switch | `screwdriver-vacuum` |
| a servo drive on the tool (the screwdriver's) | `drive` in a `gripper.json` |
| a dispenser trigger (opens a dispensing controller's shot) | `dispense` |
| a valve for an air gripper (closes its fingers; held on a stop) | `gripper` |
| the changer's lock | `changer-unlock` |

A gripper is a tool-side changer plate with the tool on it: designed like
any other part (`guides/geometry.md`) or bought (`guides/buying.md`), and
described in `grippers/<id>/gripper.json` of the application.

## Vacuum

The vacuum level is ADJUSTABLE — a simple, cheap change. A cup that holds
too weakly, or too hard for a thin or soft part, is first a matter of
setting the vacuum, not of redesigning the grasp.

## Making parts: the printer

The cell comes with a 3D printer, a Bambu Lab P1S, and ANY PLASTIC may be
planned with. Fixtures, nests, stands, feeders, jaws, gripper bodies,
adapter plates, camera or light brackets: whatever the job is better with
is printed, or bought, and assembled.

| | | |
|---|---|---|
| Build volume | 256 x 256 x 256 mm (250 mm high by default in the slicer) | maker |
| Enclosure | closed, plastic and glass, with a carbon filter | maker |
| Nozzle | 0.4 mm stainless steel fitted; 0.2, 0.6, 0.8 mm optional | maker |
| Hot end | all metal, up to 300 °C | maker |
| Build plate | up to 100 °C; textured PEI, cool, engineering, high-temperature plates | maker |
| Filaments | ideal: PLA, PETG, TPU, PVA, PET, ABS, ASA; capable: PA, PC | maker |
| Fibre-filled filaments (carbon, glass) | printed with the hardened extruder and hot end — bought and fitted when a job calls for them | maker |
| Speed | tool head up to 500 mm/s, 20 m/s² | maker |
| Several materials in one print | with an AMS unit, 4 each, up to 16 with four units | maker |

A part larger than the build volume is printed in pieces and joined.
The printer itself is a tool that can be added to: another nozzle,
extruder or hot end, or another printer or process altogether, is bought
when a job is better for it.

## What may be spent on a setup

Against what the cell itself is worth, the customer's time and money for
setting a job up are small: a set of printed fixtures, a bought
gripper or sensor, a light, a second camera, an afternoon of assembly are
all reasonable when they make the job run better. Do not hold a design
back to save a few parts or an hour of printing — choose what works best,
and say what it takes.

## Not written down yet

- the arm's rated payload and repeatability; the mass of the flange stack;
- the range the vacuum can be set over, and how fast it builds;
- the nearest distance the colour camera focuses at; its frame rates;
  the camera's weight and size;
- the force/torque sensor's ranges;
- the tool changer's rated load and what it passes to the tool besides the
  servo line;
- the screwdriver's torque.
