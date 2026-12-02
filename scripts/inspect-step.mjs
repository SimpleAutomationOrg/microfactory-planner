#!/usr/bin/env node
// Measure a STEP file from its exact geometry — what the CAD designer needs
// to know about a part before designing something that mates with it:
//
//   node scripts/inspect-step.mjs <file.step>
//   node scripts/inspect-step.mjs <file.step> --fit <other.step>
//
// For every body: its size and place, volume and centre of mass; its bores
// and bosses (diameter, axis, where it starts and ends, a full circle or an
// arc); its largest flat faces (normal and position). Millimetres, in the
// STEP's own frame. Measured from the true surfaces, not from a mesh — a
// 6.6 mm bore reads 6.600, not the facets of one.
//
// With --fit: how the two files sit together AS THEY ARE PLACED in their
// frames — the smallest gap between them, or the volume they share if they
// interfere. Model both in the frame they will stand in, then ask.
//
// The measuring is done by build123d (scripts/inspect_step.py), in the CAD
// tools' own Python: they install themselves the first time they are needed
// (scripts/cad-python.mjs).
import { runCad } from './cad-python.mjs';

const args = process.argv.slice(2);
if (!args.length || args[0].startsWith('--')) {
  console.error('usage: inspect-step.mjs <file.step> [--fit <other.step>]');
  process.exit(1);
}
runCad('inspect-step', 'scripts/inspect_step.py', args);
