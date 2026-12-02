// The CAD tools — build123d, Python on the Open CASCADE kernel — and the
// Python they run in. They are NOT part of setting the project up: they
// install themselves, into .cad/ in this folder, the first time something
// needs them (a part is modelled, a STEP is measured). About fifteen
// seconds and 600 MB, once; `uv` when it is there, else pip.
//
//   const python = cadPython('model-step');     // the path of .cad's python, installed if it was not
//   runCad('model-step', 'scripts/model_step.py', [model, out])   // run one of the Python scripts with it
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// what is installed, exactly: build123d and its library of standard parts (fasteners, threads, bearings, gears)
export const CAD_WANTS = 'build123d==0.13.0 bd-warehouse==0.4.0';

/** The CAD tools' python, installing them first if they are not there. `who` names the caller in what is said. */
export function cadPython(who) {
  const cad = join(ROOT, '.cad'), python = join(cad, 'bin/python'), ready = join(cad, '.ready');
  if (existsSync(python) && existsSync(ready) && readFileSync(ready, 'utf8').trim() === CAD_WANTS) return python;
  console.error(`${who}: installing the CAD tools for the first time (build123d, into .cad/ — about 15 seconds, once) …`);
  const t0 = Date.now();
  const sh = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, stdio: ['ignore', 2, 2] }).status === 0;
  const has = cmd => spawnSync(cmd, ['--version'], { stdio: 'ignore' }).status === 0;
  const ok = has('uv')
    ? sh('uv', ['venv', '--quiet', '--python', '>=3.11,<3.15', cad]) && sh('uv', ['pip', 'install', '--quiet', '--python', python, ...CAD_WANTS.split(' ')])
    : sh('python3', ['-m', 'venv', cad]) && sh(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...CAD_WANTS.split(' ')]);
  if (!ok) {
    console.error(`${who}: the CAD tools could not be installed (above). They need Python 3.11–3.14 and the network to PyPI.`);
    process.exit(2);
  }
  writeFileSync(ready, CAD_WANTS + '\n');
  console.error(`${who}: installed in ${Math.round((Date.now() - t0) / 1000)} s`);
  return python;
}

/** Run one of the project's Python CAD scripts and leave with its exit code. */
export function runCad(who, script, args) {
  const r = spawnSync(cadPython(who), [join(ROOT, script), ...args], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
