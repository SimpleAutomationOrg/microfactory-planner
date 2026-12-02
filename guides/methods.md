---
order: 6
title: Methods
when: deciding HOW a step will be done — finding a part or a wire, grasping, inserting, screwing, inspecting, calibrating — before planning it or when the first way did not work
---

# Methods: the ways a step can be done

The work here is mostly wire and connector harnesses and device assembly.
This is the list of METHODS there are for its steps, kept so that a
solution is easier to find. Like the robot's `hardware.md`, it is a list
of tools, not of limits: when a step does not work one way, pick another
from here, combine two, or find one that is not listed — and then add it.

- Read it when planning how a step will be done, and again when a step
  fails for a reason a different method would remove.
- A method that needs something the cell does not have yet — a second
  camera, a light, a printed mount, a compliant gripper, a model to be
  trained — is still a candidate: say what it takes (`hardware.md`,
  "What may be spent on a setup").
- In a step, name the method the real robot would use where it is not
  obvious — the `real` option of the command (`guides/steps.md`, "Sim and
  real"); the viewer shows it as the step runs. High level only: the real
  robot's program is made by another system.
- When a method has been made to work in an application, write how in
  that application's `notes/`, and when the pattern is stable, as a
  recipe in `recipes/`.

## Where to start for harness and device assembly

| Method | What it gives |
|---|---|
| Force-guided insertion | a connector or part pushed home by following the forces |
| Stereo depth with SGBM | the position of an object from the stereo pair |
| Multi-view reconstruction of a part | the 3D shape of a part from several pictures |
| Wire tracing in images (FASTDLO, RT-DLO, mBEST) | each wire as its own curve, also where wires cross — the base of any wire pick |
| CAD-based 6D pose (FoundationPose, MegaPose) | the pose of a connector or housing from one picture and its CAD model, no training per part |
| Multi-view triangulation with the wrist camera | the arm moves the camera 100 – 200 mm between pictures; the known motion is a wide baseline, far better depth than the 75 mm stereo pair |
| Visual servoing for the last millimetres | the loop closed on the picture, so calibration and grasp errors stop mattering |
| Click detection with a pull test | the force signature of a latch engaging, then a small pull that confirms the connector is seated |
| Anomaly detection from good examples (PatchCore, EfficientAD) | inspection trained on 20 – 50 pictures of correct assemblies, no defect examples needed |

## Finding rigid parts

- **Fiducials (AprilTag, ArUco)** on trays, fixtures and printed nests:
  cheap and exact, and they can be printed into the fixture.
- **Shape-based template matching** (edge templates, LINE-MOD): fast 2D
  pose of a flat part on a known plane.
- **Point-cloud registration**: point-pair features (PPF) for the first
  guess, ICP to refine against the CAD.
- **Stereo depth**: SGBM, or learned stereo
  (FoundationStereo, RAFT-Stereo) for thin, shiny or textureless things
  such as pins and wires.
- **Active stereo**: the camera's infrared dot projector gives texture to
  plain plastic.
- **Multi-view triangulation** with the wrist camera moved by the arm.
- **CAD-based 6D pose** from one picture (FoundationPose, MegaPose).
- **Localisation by touch**: three faces of a fixture probed with guarded
  moves give its pose exactly.

## Wires and harnesses

- **Segmentation**: SAM 2 with a prompt, or plain colour thresholds when
  the wire colours are known.
- **Wire tracing** (FASTDLO, RT-DLO, mBEST): separate wires through
  crossings.
- **3D wire shape**: the wire traced in two or more views, a spline
  fitted.
- **Tracking while it moves** (TrackDLO, CDCPD): the wire's shape followed
  through a manipulation, also when partly hidden.
- **Wire simulation**: Cosserat rod or discrete elastic rod models;
  MuJoCo has a cable model, so a wire can be shown and planned in this
  simulation.
- **Cable sliding**: a loose grip slid along the wire until the terminal
  is reached — finds the end without seeing it.
- **Tension control** with the force/torque sensor while routing through
  clips and combs.
- **In-hand pose correction**: the picked terminal held in front of a
  camera, its roll and offset measured and corrected before insertion.
- **Pin-out check**: the wire colour at each cavity classified and
  compared with the wiring table.
- **Routing fixtures**: printed combs, forks and guides that hold a wire
  where the next step needs it.

## Insertion and contact

- **Force-guided insertion**, inside the general
  frame of **admittance / impedance control** and hybrid force-position
  control.
- **Spiral or Lissajous search** when the hole is missed by a fraction of
  a millimetre.
- **Tilt-and-align**: one edge entered first, then turned upright — works
  without chamfers.
- **Wiggle (dither)** to free an insertion that jams.
- **Contact-state classification**: "on the surface", "in the chamfer",
  "jammed", "seated" told apart from the force trace.
- **Click detection and pull test** to confirm a latch.
- **Visual servoing** for the final alignment.
- **Passive compliance**: a printed flexure or remote-centre-compliance
  mount on the gripper often replaces a great deal of control code.
- **Payload identification** for the force/torque sensor, so the tool's
  weight is subtracted correctly in every orientation.

## Screwdriving

- **Reverse turn to find the thread start**: turn backwards until the
  screw drops, then drive.
- **Torque-angle monitoring**: tells cross-threading, a stripped thread,
  a missing screw, a screw left floating.
- **Spiral hole search** with a light push.

## Inspection

- **Anomaly detection from good examples** (PatchCore, EfficientAD).
- **Golden-image comparison** after registering the picture to a
  reference.
- **Seating height**: the height of a connector against its housing,
  from stereo or several views.
- **Barcode, DataMatrix and OCR** for labels and part marking.
- **Asking a vision-language model** (a picture and a question): flexible
  checks with no training — good for "is the latch closed", weaker for
  exact measurements.

## Grasping and planning

- **Suction grasp scoring**: flat, sealed patches found from surface
  normals (the Dex-Net suction heuristic).
- **Antipodal grasp sampling** for finger grippers.
- **Assembly sequence from CAD** (assembly by disassembly): the CAD
  assembly taken apart in simulation, the order reversed.
- **Time-optimal path parametrisation (TOPP-RA)** to shorten the cycle on
  paths that already work.
- **Flexible feeding**: a vibrating plate and vision to separate bulk
  parts, instead of a feeder per part.

## Calibration

- **Hand-eye calibration** (AX = XB).
- **Tool-tip calibration** by vision or by touch.
- **Intrinsics per focus position**: an auto-focus lens changes its focal
  length a little with focus — calibrate at the lens positions used, or
  lock one.

## Reconstructing a part

- **Multi-view photogrammetry**.
- **TSDF fusion** with the camera poses known from the arm: a dense model
  with no feature matching.
- **Gaussian splatting / NeRF**: shiny or thin objects where
  photogrammetry fails.
- **Silhouette carving**, on a turntable or in the gripper: the outer
  shape of a small part, quickly.

## Learned skills

- **Imitation learning (ACT, Diffusion Policy)**: for a step too
  irregular to program, such as routing a floppy wire, from a few dozen
  demonstrations.
- **Residual reinforcement learning** on top of an impedance controller,
  to tune a hard insertion.
