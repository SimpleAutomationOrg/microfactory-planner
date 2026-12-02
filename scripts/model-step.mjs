#!/usr/bin/env node
// Model new solid geometry and write it as a print STEP file — for the
// fixtures and parts that are DESIGNED here (a nest, a tray, a jaw, a
// stand) rather than bought or handed over as CAD. The STEP it writes is
// the source of truth; make the meshes from it with
// scripts/step-to-mesh.mjs, like any other print file.
//
//   node scripts/model-step.mjs applications/<app>/print/<part>.model.py
//   -> applications/<app>/print/<part>.step   (beside the model, mm)
//
// THE WAY TO MODEL IS build123d (Python, on the Open CASCADE kernel): true
// cylinders, bores, fillets, chamfers, booleans, sketches and extrusions,
// faces and edges picked by rule — the same kind of file a desktop CAD
// exports. A model is a small Python file, kept in print/ next to the STEP
// it makes so the part can be changed and rebuilt:
//
//   # nest.model.py — everything in MILLIMETRES, z up
//   from build123d import *
//
//   with BuildPart() as nest:
//       with BuildSketch():
//           RectangleRounded(100, 75, 4)
//       extrude(amount=8)                                   # the plate: z 0..8
//       with Locations((0, 0, 8)):                          # from its top face, downward:
//           Box(60.4, 40.4, 5, align=(Align.CENTER, Align.CENTER, Align.MAX), mode=Mode.SUBTRACT)
//       with Locations((37.5, 25, 8)):
//           CounterBoreHole(radius=3.3, counter_bore_radius=5.5, counter_bore_depth=3.5)   # M6
//       chamfer(nest.edges().group_by(Axis.Z)[-1], length=0.5)                             # the top edges
//
//   bodies = {"nest": (nest.part, (0.2, 0.6, 0.3))}        # name -> part, or (part, colour r g b 0..1)
//
// The model ends with `bodies`: what it made, by name — the names are what
// step-to-mesh.mjs --list shows and what it takes as <body>. Several bodies
// go into one STEP. build123d's documentation: https://build123d.readthedocs.io
// Standard parts (screws, nuts, threads, bearings, gears) come from
// bd_warehouse, installed with it: `from bd_warehouse.fastener import …`.
//
// THE CAD TOOLS INSTALL THEMSELVES THE FIRST TIME a model is built or a
// STEP is measured: build123d into .cad/ in this folder (about 15 seconds,
// 600 MB, once — scripts/cad-python.mjs). Nothing is installed until then.
//
// Model the part in the frame it will stand in (origin where the layout
// pose puts it), and CHECK the sizes and volumes printed below against
// what you meant — a boolean that missed leaves the size unchanged.
// Check a part with scripts/inspect-step.mjs (exact sizes, bores, the fit
// against a mating part) and LOOK at it with scripts/look.mjs.
//
import { runCad } from './cad-python.mjs';

const [model] = process.argv.slice(2);
if (!model || !/\.model\.py$/.test(model)) {
  console.error('usage: model-step.mjs <path/to/part.model.py>   (writes path/to/part.step)');
  process.exit(1);
}
runCad('model-step', 'scripts/model_step.py', [model, model.replace(/\.model\.py$/, '.step')]);
