#!/usr/bin/env node
// Build microfactory as an ARTIFACT: a page that runs with no computer
// behind it and asks for no access to one.
//
//   node scripts/build-artifact.mjs --live [--out dist/live]      the page that stands BESIDE A CHAT with
//                                                                 Claude, compiled from this folder as it is
//   node scripts/build-artifact.mjs --live --published            no build: note that what is in dist/live
//                                                                 has been published (see "files_changed")
//   node scripts/build-artifact.mjs --share [--out dist/share]    the link for anyone: the project's starter
//                                                                 application, exactly as committed
//   … --dirty       (--share) build from a working tree that differs from its commit
//
// What comes out, ready to hand to the Artifact tool:
//
//   <out>/index.html          the page: the viewer's own markup and styles,
//                             and the entry viewer/share.js
//   <out>/viewer/*.js         the viewer's modules, as they are
//   <out>/ws/files.json       the PACK: every file the page reads — the
//                             robot, the application(s), the guides and
//                             recipes, the step API types — text inline,
//                             meshes by reference
//   <out>/ws/b/<name>.txt     the meshes of the pack, gzip'd, as base64 text
//                             (artifacts serve text and no arbitrary
//                             binary files; the page inflates them)
//   <out>/ws/mujoco.wasm.txt  MuJoCo's compiled physics, from node_modules:
//                             the one third-party file carried, because a
//                             page may not fetch it from the CDN. The
//                             module that runs it comes from the CDN, at
//                             exactly that version; so does three.js
//   <out>/publish.json        the arguments of the publish call
//   <out>-report.txt          what went in, for a person to read
//
// There is no folder and no server behind such a page: the page engine
// (viewer/page-engine.js) answers the viewer's requests from the pack. No
// python, no scripts ride in it.
//
// THE LIVE EDITION (--live): the agent is Claude in the chat the page
// stands beside, working in a clone of this repository (AGENTS.md, "Run"),
// and that clone is the source of truth. Its pack is the WORKING TREE:
// every application in applications/ (read from the folder itself:
// applications are kept out of git, all but the demo), and beside them
// every file git does not ignore, committed or not — the page shows what
// the agent has just made. It is
// the person's own private artifact, compiled again whenever the files
// change. A file that is neither text nor a mesh (a STEP source) stays in
// the clone and is listed as left out; a mesh that is not plain geometry
// is carried and said in the report.
// It is published again and again, so a publish should send only what
// changed: its meshes are carried under names made from their content
// (unchanged mesh, unchanged file), and publish.json names, beside `files`
// (everything, for the first publish), `files_changed` — what differs from
// the last build that was marked as published (`--live --published`, run
// after a publish went through), with `null` for a file that is gone.
// scripts/live.mjs runs the loops, this build, and prints the publish call.
//
// THE SHAREABLE EDITION (--share) is given to anyone, so what may go in is
// decided here and nowhere else:
//
//  - only files TRACKED by git, so nothing local rides along — the
//    viewer's modules too. And the build is stamped with its commit, so it
//    must BE that commit: it is refused when a file it carries differs
//    from the commit or a viewer module is untracked. --dirty builds
//    anyway, the stamp marked "+dirty", for trying out work that is not
//    committed yet (the tests build that way);
//  - of applications/, only the starter ones named in artifact.json
//    ("starter") — an application is somebody's work and is not given
//    away by being committed;
//  - text files as text; meshes only when scripts/mesh-check.mjs accounts
//    for every byte as geometry; anything else stops the build.
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, copyFileSync, statSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { checkMesh } from './mesh-check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const oi = args.indexOf('--out');
const LIVE = args.includes('--live');
const SHARE = LIVE || args.includes('--share');      // the live page is the shareable page, fed differently
const DIRTY = LIVE || args.includes('--dirty');
if (args.includes('--published') && !LIVE) { console.error('build-artifact: --published goes with --live'); process.exit(1); }
if (!SHARE) { console.error('build-artifact: say which page to build: --live (the page beside a chat, from this folder as it is) or --share (the link for anyone, exactly the commit)'); process.exit(1); }
const OUT = join(ROOT, oi >= 0 ? args[oi + 1] : LIVE ? 'dist/live' : 'dist/share');
const REPORT = OUT.replace(/[\\/]+$/, '') + '-report.txt';
const fail = msg => { console.error(`build-artifact: ${msg}`); process.exit(1); };

// what the publish call may carry (the Artifact tool's limits)
const LIMITS = { files: 255, text: 16e6, binary: 15e6, total: 64e6 };
const TITLE = 'Microfactory';
const DESCRIPTION = LIVE
  ? 'A robot cell beside your chat with Claude: watch it, run its steps and loop — Claude builds and changes it in the chat.'
  : 'A robot cell in a page: watch it, run and reorder its steps, make and import applications — nothing to install, your changes stay in your browser.';
// the module the page starts with, and what it asks of the platform: saving a file (Export)
const ENTRY = 'share.js';
const CAPABILITIES = { downloads: true };

// ---- the live edition: what was published last (path -> sha256), and marking a build as published ----
const PUBLISHED = OUT.replace(/[\\/]+$/, '') + '-published.json';
const outShas = () => {
  const found = {};
  const walkOut = d => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walkOut(join(d, e.name)) : e.name !== 'publish.json' && (found[relative(OUT, join(d, e.name)).split('\\').join('/')] = createHash('sha256').update(readFileSync(join(d, e.name))).digest('hex')); };
  walkOut(OUT);
  delete found['index.html'];                  // the page itself is sent with every publish
  return found;
};
if (args.includes('--published')) {
  if (!LIVE) fail('--published goes with --live');
  if (!existsSync(join(OUT, 'index.html'))) fail(`nothing is built in ${relative(ROOT, OUT)}: build first`);
  writeFileSync(PUBLISHED, JSON.stringify(outShas()));
  console.log(`noted: ${relative(ROOT, OUT)} is what is published — the next build names only what changed since`);
  process.exit(0);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'viewer'), { recursive: true });
mkdirSync(join(OUT, 'ws/b'), { recursive: true });

// ---- what git knows ----
const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' });
const lines = text => text.split('\n').filter(Boolean);
let knownModules = null, untrackedModules = [], changed = [];
try {
  knownModules = lines(git('ls-files', '--', 'viewer')).filter(f => /^viewer\/[^/]+\.js$/.test(f)).map(f => f.slice('viewer/'.length));
  untrackedModules = lines(git('ls-files', '--others', '--exclude-standard', '--', 'viewer')).filter(f => /^viewer\/[^/]+\.js$/.test(f)).map(f => f.slice('viewer/'.length));
  // tracked files whose content here is not the commit's (staged or not)
  changed = lines(git('diff', '--name-only', 'HEAD', '--'));
} catch { /* not a checkout: the pack below says so */ }

// ---- the viewer's modules, unchanged ----
const onDisk = readdirSync(join(ROOT, 'viewer')).filter(f => f.endsWith('.js'));
const modules = onDisk.filter(f => !knownModules || knownModules.includes(f) || (DIRTY && untrackedModules.includes(f)))
  .sort();
const leftOut = onDisk.filter(f => !modules.includes(f));
for (const f of modules) copyFileSync(join(ROOT, 'viewer', f), join(OUT, 'viewer', f));
if (!modules.includes(ENTRY)) fail(untrackedModules.includes(ENTRY)
  ? `viewer/${ENTRY} is not tracked by git: commit it, or build with --dirty to try out uncommitted work`
  : `viewer/${ENTRY} is missing`);

// ---- the page, from the viewer's own index.html (one source for both) ----
const html = readFileSync(join(ROOT, 'viewer/index.html'), 'utf8');
const pick = (re, what) => { const m = re.exec(html); if (!m) fail(`viewer/index.html: no ${what}`); return m[1]; };
const style = pick(/<style>([\s\S]*?)<\/style>/, '<style>');
const importmap = pick(/<script type="importmap">([\s\S]*?)<\/script>/, 'import map');
const body = pick(/<body>([\s\S]*?)<\/body>/, '<body>')
  .replace(/<script type="module" src="\.\/[\w.-]+"><\/script>\s*/g, '');      // app.js: the entry loads it
if (/<script/.test(body)) fail('viewer/index.html: a script in <body> that the build does not know');

let commit = 'unknown';
try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(); } catch { /* not a checkout */ }
const built = new Date().toISOString().slice(0, 16).replace('T', ' ');
// (what differs from the commit, among the files this build carries, is worked out once the pack is listed)

// ---- the workspace pack ----
let starter = [];
try { starter = JSON.parse(readFileSync(join(ROOT, 'artifact.json'), 'utf8')).starter ?? []; } catch { /* none */ }
// (LICENSE names its holder, a person: it stays in the repository)
const LEFT_OUT = [/^\.claude\//, /^docs\//, /^artifact\.json$/, /^README\.md$/, /^LICENSE$/];
const PACK_TEXT = /(\.(js|mjs|ts|py|json|md|sh|html|txt)|^LICENSE|^\.gitignore)$/;
// the shareable edition's pack: what the page itself reads, and nothing that needs a computer
const SHARE_KEEPS = [/^cell_fr3\//, /^applications\//, /^guides\//, /^recipes\//, /^viewer\/cell\.d\.ts$/];
// (the live edition: the folder as it is — what git tracks and what it does not ignore; and EVERY application
//  in applications/, read from the folder itself, because applications are kept out of git (.gitignore) and
//  the page beside a chat is where their owner looks at them)
const APP_SKIP_DIRS = new Set(['.git', '__pycache__', 'node_modules', 'materials', 'chats', 'runs']);
const APP_SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);
function applicationFiles() {
  const out = [];
  const walk = rel => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!APP_SKIP_DIRS.has(e.name)) walk(`${rel}/${e.name}`); }
      else if (e.isFile() && !APP_SKIP_FILES.has(e.name)) out.push({ mode: '100644', path: `${rel}/${e.name}` });
    }
  };
  let ids = [];
  try { ids = readdirSync(join(ROOT, 'applications'), { withFileTypes: true }).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort(); } catch { /* none */ }
  for (const id of ids) if (existsSync(join(ROOT, 'applications', id, 'application.json'))) walk(`applications/${id}`);
  return out;
}
const listed = LIVE
  ? [...execFileSync('git', ['-c', 'core.quotePath=false', 'ls-files', '-co', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean)
      .filter(path => !path.startsWith('applications/')).map(path => ({ mode: '100644', path })), ...applicationFiles()]
  : execFileSync('git', ['ls-files', '-s'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
    .map(l => { const [mode, , , ...path] = l.split(/\s+/); return { mode, path: path.join(' ') }; });
const tracked = listed
  .filter(f => !LEFT_OUT.some(re => re.test(f.path)))
  .filter(f => !SHARE || SHARE_KEEPS.some(re => re.test(f.path)))
  .filter(f => LIVE || !f.path.startsWith('applications/') || starter.includes(f.path.split('/')[1]))
  .filter(f => existsSync(join(ROOT, f.path)));
if (LIVE) {
  starter = [...new Set(tracked.filter(f => /^applications\/[^/]+\/application\.json$/.test(f.path)).map(f => f.path.split('/')[1]))];
  if (!starter.length) fail('there is no application in applications/: the page would have nothing to open');
}
for (const id of starter) if (!tracked.some(f => f.path === `applications/${id}/application.json`)) fail(`starter application '${id}' is not in the repository`);
// (the installed app can start with no application and make one; a page with none has nothing to open)
if (SHARE && !LIVE && !starter.length) fail('the shareable edition needs a starter application: name one in artifact.json ("starter")');
// ---- is this build its commit? ----
const carriedPaths = new Set([...tracked.map(f => f.path), ...modules.map(f => `viewer/${f}`), 'viewer/index.html']);
// (an untracked module counts where it is carried, --dirty, and where it must stop the build, --share)
const strays = untrackedModules;
const differs = [...changed.filter(f => carriedPaths.has(f)), ...strays.map(f => `viewer/${f} (untracked)`)].sort();
if (differs.length) {
  if (SHARE && !DIRTY) fail(`the working tree is not commit ${commit} — the shareable edition is given to anyone and must be exactly its commit:\n  ${differs.join('\n  ')}\ncommit these (or remove what should not go), or build with --dirty to try out uncommitted work`);
  commit += '+dirty';
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pack = { version: '', files: [] };
const report = [];
let bins = 0;
const carried = new Map();      // sha -> the file that carries it
for (const f of tracked) {
  const bytes = readFileSync(join(ROOT, f.path));
  const entry = { path: f.path, sha: sha(bytes), size: bytes.length };
  if (f.mode === '100755') entry.exec = true;
  if (LIVE && /^applications\/.*\.py$/.test(f.path)) {
    // a part's model (print/<part>.model.py): CAD the agent runs, not something the page reads
    report.push(`left  ${f.path}  ${bytes.length} bytes — a program (a part's model): not carried, it stays in the folder`);
    continue;
  }
  if (/^applications\/[^/]+\/print\//.test(f.path)) {
    // what a part is made from (print/: its STEP, its model): the agent's CAD, in the repository — no page reads it
    report.push(`left  ${f.path}  ${bytes.length} bytes — a part's CAD source: not carried, it stays in the repository`);
    continue;
  }
  if (/\.(glb|stl)$/.test(f.path)) {
    let info = null;
    try { info = checkMesh(f.path, new Uint8Array(bytes)); }
    catch (e) {
      // the live page is the person's own work shown to themselves: carried as it is, and said in the report
      if (!LIVE) fail(`${f.path}: ${e.message} — a mesh must be geometry only (scripts/clean-mesh.mjs strips a GLB)`);
      report.push(`mesh  ${f.path}  ${bytes.length} bytes — NOT plain geometry (${e.message}); carried as it is. scripts/clean-mesh.mjs strips a GLB`);
    }
    // the same mesh in two places (a kit gripper and its copy in an application) is carried once
    if (!carried.has(entry.sha)) {
      carried.set(entry.sha, LIVE ? `ws/b/${entry.sha.slice(0, 10)}.txt` : `ws/b/${bins++}.txt`);
      bins += LIVE ? 1 : 0;
      writeFileSync(join(OUT, carried.get(entry.sha)), (SHARE ? gzipSync(bytes, { level: 9 }) : bytes).toString('base64'));
    }
    entry.bin = carried.get(entry.sha);
    if (SHARE) entry.enc = 'gzip';
    const mm = info?.bounds[1].map((h, k) => Math.round((h - info.bounds[0][k]) * 1000));
    if (info) report.push(`mesh  ${f.path}  ${info.triangles} triangles, ${mm.join(' x ')} mm${info.text.length ? '  text: ' + JSON.stringify(info.text) : ''}`);
  } else if (PACK_TEXT.test(f.path)) {
    try { entry.text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail(`${f.path} is not text`); }
    if (entry.text.includes(homedir())) fail(`${f.path} contains this computer's home folder path`);
    report.push(`text  ${f.path}  ${bytes.length} bytes`);
  } else if (LIVE) {
    // a STEP source, a photo: the page does not read it, and it stays where the agent works
    report.push(`left  ${f.path}  ${bytes.length} bytes — neither text nor a mesh: not carried, it stays in the folder`);
    continue;
  } else fail(`${f.path} is neither text nor a mesh: the app may not carry it`);
  pack.files.push(entry);
}
// the pack's version is its content: two builds of the same files are the same version
pack.version = sha(pack.files.map(f => `${f.path} ${f.sha}`).join('\n')).slice(0, 12);
// ---- MuJoCo's compiled physics, in the shareable edition only ----
// Not a file of the workspace (it stays out of pack.files): the page engine
// answers the two addresses the viewer asks MuJoCo at from this record.
if (SHARE) {
  const MJ = join(ROOT, 'node_modules/@mujoco/mujoco');
  let version, wasm;
  try {
    version = JSON.parse(readFileSync(join(MJ, 'package.json'), 'utf8')).version;
    wasm = readFileSync(join(MJ, 'mujoco.wasm'));
  } catch { fail('MuJoCo is not installed here: run `npm install`, then build again'); }
  // the page imports the module from the CDN at this version: it must be one exact version, the one the lock file names
  if (!/^\d+\.\d+\.\d+$/.test(version)) fail(`unexpected MuJoCo version ${version}`);
  let pinned = null;
  try { pinned = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages?.['node_modules/@mujoco/mujoco']?.version ?? null; } catch { /* no lock file */ }
  if (pinned && pinned !== version) fail(`node_modules has MuJoCo ${version}, package-lock.json names ${pinned}: run \`npm install\``);
  const text = gzipSync(wasm, { level: 9 }).toString('base64');
  pack.mujoco = { version, wasm: 'ws/mujoco.wasm.txt', enc: 'gzip', sha: sha(wasm), size: wasm.length };
  if (sha(gunzipSync(Buffer.from(text, 'base64'))) !== pack.mujoco.sha) fail('mujoco.wasm did not survive its packing');
  writeFileSync(join(OUT, pack.mujoco.wasm), text);
  report.push(`wasm  node_modules/@mujoco/mujoco/mujoco.wasm  ${wasm.length} bytes, MuJoCo ${version} — the one third-party file carried`);
  // nothing that needs a computer may ride in this pack
  const stray = pack.files.find(f => /\.py$|^scripts\/|^test\//.test(f.path));
  if (stray) fail(`${stray.path} is in the shareable pack: it carries only what the page reads`);
}
writeFileSync(join(OUT, 'ws/files.json'), JSON.stringify(pack));
writeFileSync(REPORT, `workspace pack ${pack.version} — ${pack.files.length} files\n` + report.join('\n') + '\n');

// The Artifact tool wraps this in its own <!doctype html>…<body>: no html,
// head or body tags here; the title and the styles come first.
const page = `<title>${TITLE}</title>
<style>
/* the app commits to one dark look */
:root { color-scheme: dark; }
${style.trim()}
</style>
<script>window.MICROFACTORY_BUILD = ${JSON.stringify({ commit, built, pack: pack.version, ...(SHARE ? { edition: LIVE ? 'live' : 'share' } : {}) })};</script>
<script type="importmap">${importmap.trim()}</script>
${body.trim()}
<script type="module" src="./viewer/${ENTRY}"></script>
`;
writeFileSync(join(OUT, 'index.html'), page);

// ---- check what is going out ----
const all = [];
const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(join(d, e.name)) : all.push(join(d, e.name)); };
walk(OUT);
const supporting = all.filter(f => f !== join(OUT, 'index.html')).sort();
const TEXT = /\.(js|html|json|css|md|txt)$/;
const MAY_CARRY = SHARE
  ? /^(index\.html|viewer\/[\w.-]+\.js|ws\/files\.json|ws\/b\/[0-9a-f]+\.txt|ws\/mujoco\.wasm\.txt)$/
  : /^(index\.html|viewer\/[\w.-]+\.js|ws\/files\.json|ws\/b\/\d+\.txt)$/;
let total = 0;
for (const f of all) {
  const size = statSync(f).size, rel = relative(OUT, f);
  total += size;
  if (!MAY_CARRY.test(rel)) fail(`${rel} is not something the artifact may carry`);
  if (size > (TEXT.test(f) ? LIMITS.text : LIMITS.binary)) fail(`${rel} is ${(size / 1e6).toFixed(1)} MB: over the limit for one file`);
  if (TEXT.test(f)) {
    const text = readFileSync(f, 'utf8');
    // nothing of this machine or its owner may ride along
    if (text.includes(homedir())) fail(`${rel} contains this computer's home folder path`);
  }
}
if (supporting.length + 1 > LIMITS.files) fail(`${supporting.length + 1} files: over the limit of ${LIMITS.files}`);
if (total > LIMITS.total) fail(`${(total / 1e6).toFixed(1)} MB in all: over the limit of ${LIMITS.total / 1e6} MB`);

// every import in the shipped modules must be one the page can load:
// a module shipped beside it, a name in the import map, or the CDN
const names = Object.keys(JSON.parse(importmap).imports);
for (const f of modules) {
  // (comments aside: a JSDoc type may name a .d.ts the page never loads)
  const text = readFileSync(join(OUT, 'viewer', f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  for (const m of text.matchAll(/(?:^|\n)\s*import\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const spec = m[1] ?? m[2];
    const ok = spec.startsWith('./') ? modules.includes(spec.slice(2))
      : names.some(n => (n.endsWith('/') ? spec.startsWith(n) : spec === n)) || spec.startsWith('https://cdn.jsdelivr.net/npm/');
    if (!ok) fail(`viewer/${f} imports '${spec}', which the installed page cannot load`);
  }
}

// ---- what only the shareable edition must hold to ----
if (SHARE) {
  const code = f => readFileSync(join(OUT, 'viewer', f), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  // it asks for no access to a computer: no manifest that would, no module that uses one
  if (/claude-artifacts-manifest|full-access/.test(page)) fail('the page carries a manifest asking for access to the computer');
  for (const f of modules) if (/claude-artifacts-manifest|full-access|use\(\s*['"]desktop['"]\s*\)/.test(code(f))) fail(`viewer/${f} asks for access to the computer`);
  // every request the viewer makes of its server is one the page engine answers
  // (a literal may be the start of an address put together in the code: '/__run/' + action)
  const { ROUTES } = await import(new URL('../viewer/page-engine.js', import.meta.url).href);
  for (const f of modules) for (const m of code(f).matchAll(/['"`](\/__[a-z]+(?:\/[a-z]+)*)/g))
    if (!ROUTES.includes(m[1]) && !ROUTES.some(r => r.startsWith(m[1] + '/'))) fail(`viewer/${f} requests ${m[1]}, which the page engine does not answer`);
  // code from the CDN is named at one exact version (or one read at run time and checked there: MuJoCo's)
  for (const [where, text] of [['the import map', importmap], ...modules.map(f => [`viewer/${f}`, code(f)])])
    for (const m of text.matchAll(/https:\/\/cdn\.jsdelivr\.net\/npm\/[^'"`\s)]*/g))
      if (!/\/npm\/(@[\w.-]+\/)?[\w.-]+@(\d+\.\d+\.\d+(\/|$)|\$\{)/.test(m[0])) fail(`${where} loads ${m[0]} without naming an exact version`);
}

// ---- the publish call, as data ----
const rel = f => relative(ROOT, f).split('\\').join('/');
const publish = {
  file_path: rel(join(OUT, 'index.html')),
  files: Object.fromEntries(supporting.map(f => [relative(OUT, f).split('\\').join('/'), rel(f)])),
  capabilities: CAPABILITIES,
  title: TITLE,
  description: DESCRIPTION,
  icon: 'robot',
  build: { commit, built, pack: pack.version },
};
let changedNote = '';
if (LIVE) {
  // said the short way, since an agent types it out: the folder once (`root`), then each file by its own path
  publish.root = rel(OUT);
  publish.files = supporting.map(f => ({ path: relative(OUT, f).split('\\').join('/') }));
  // what a publish over the last published build has to send, and what it has to take away
  let was = null;
  try { was = JSON.parse(readFileSync(PUBLISHED, 'utf8')); } catch { /* nothing published from here yet */ }
  if (was) {
    const now = outShas();
    publish.files_changed = Object.fromEntries([
      ...Object.keys(now).filter(f => was[f] !== now[f]).sort().map(f => [f, f]),
      ...Object.keys(was).filter(f => !(f in now)).sort().map(f => [f, null]),
    ]);
    const n = Object.keys(publish.files_changed).length;
    changedNote = `since the last publish: ${n} of ${supporting.length} files changed — a publish to the same artifact needs only "files_changed"`;
  } else changedNote = 'nothing is marked as published from here yet: the first publish sends "files"; after it, run this with --live --published';
}
writeFileSync(join(OUT, 'publish.json'), JSON.stringify(publish, null, 1) + '\n');

console.log(`built ${rel(OUT)}: the page + ${supporting.length} files, ${(total / 1e6).toFixed(1)} MB (commit ${commit}); workspace pack ${pack.version}, ${pack.files.length} files — listed in ${rel(REPORT)}`);
console.log(`publish with the arguments in ${rel(join(OUT, 'publish.json'))}`);
if (leftOut.length) console.log(`left out, not tracked by git: ${leftOut.map(f => `viewer/${f}`).join(', ')} (--dirty takes them in)`);
if (changedNote) console.log(changedNote);
if (LIVE) console.log(`the folder as it is: ${starter.length} application(s) — ${starter.join(', ')}${differs.length ? `; ${differs.length} carried file(s) differ from commit ${commit.replace('+dirty', '')}` : ''}`);
else if (differs.length) console.log(`NOT the commit it is stamped with (${commit}) — ${differs.length} file(s) differ: ${differs.join(', ')}`);
