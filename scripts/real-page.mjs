// The REAL page, opened with no screen: the page that stands beside a chat is compiled from the folder
// as it is and opened in a headless browser. scripts/shot.mjs takes pictures of it, scripts/film.mjs
// films it. See shot.mjs for which browser is used and why the network is not needed.
//
//   const { page, failed, errors, stop } = await openRealPage({ app, width, height, noCdn, who, outDir, gpu, init })
//
// `scale`: how many picture pixels one pixel of the page is (a recording drawn finer than the page is laid out).
// `stop(code)` closes everything and exits. `failed` is true when the page did not load the cell (what
// went wrong has been printed). `gpu`: draw with the machine's graphics card where there is one (a film
// of thousands of frames), not in software. `init`: a function run in the page before its own code.
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, normalize, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export async function openRealPage({ app, width: W, height: H, noCdn = false, who = 'shot', outDir = 'dist/shot', gpu = false, init = null, DRAWN = '', scale = 1 }) {
const cannot = msg => { console.error(`${who}: ${msg}`); process.exit(2); };
// ---- the browser ----
let chromium;
try { ({ chromium } = await import('playwright-core')); }
catch { cannot(`playwright-core is not installed here: run \`npm install\` (it is a dev dependency). ${DRAWN}`); }
// no GPU in a sandbox: WebGL is drawn in software
const ARGS = gpu ? ['--ignore-gpu-blocklist', '--enable-webgl', '--enable-gpu', '--use-angle=default']
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'];
const launch = executablePath => chromium.launch({ headless: true, args: ARGS, ...(executablePath ? { executablePath } : {}) });
// a Chrome that is already here: the one the environment names, or the usual places
const installed = [process.env.CHROME_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(p => p && existsSync(p));
let browser = null, why = [];
for (const exe of installed) {
  try { browser = await launch(exe); break; } catch (e) { why.push(`${exe}: ${String(e?.message).split('\n')[0]}`); }
}
if (!browser) {
  try { browser = await launch(); }
  catch (first) {
    if (!/Executable doesn't exist/.test(String(first?.message))) why.push(String(first?.message).split('\n')[0]);
    console.error(who + ': no browser here yet — downloading Chromium\'s headless shell (about 100 MB, once) …');
    const got = spawnSync('npx', ['--no-install', 'playwright-core', 'install', 'chromium-headless-shell'], { cwd: ROOT, stdio: ['ignore', 2, 2] });
    if (got.status !== 0) cannot(`no browser could be had: none is installed${why.length ? ` that starts (${why.join('; ')})` : ''}, and the download failed (exit ${got.status}). ${DRAWN}`);
    try { browser = await launch(); }
    catch (e) { cannot(`the browser was downloaded but does not start: ${String(e?.message).split('\n').slice(0, 3).join(' ')} — on Linux it may need system libraries (npx playwright-core install-deps chromium). ${DRAWN}`); }
  }
}
const stop = async code => { try { await browser.close(); } catch { /* going anyway */ } server?.close(); process.exit(code); };

// ---- the page, compiled from the folder as it is (its own folder: the published one is not touched) ----
let server = null;
try { execFileSync('node', ['scripts/build-artifact.mjs', '--live', '--out', outDir], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { console.error(`${who}: the page could not be compiled:\n${(e.stderr || e.stdout || e.message).trim()}`); await stop(2); }
const OUT = join(ROOT, outDir);
const TYPES = { '.js': 'text/javascript', '.json': 'application/json', '.txt': 'text/plain', '.html': 'text/html' };
// (the build leaves the document's own tags to the Artifact tool: they are put around it here)
const document_ = () => `<!doctype html><html><head><meta charset="utf8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${readFileSync(join(OUT, 'index.html'), 'utf8')}</body></html>`;
server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/' || path === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(document_()); }
  const file = join(OUT, normalize(path));
  if (!file.startsWith(OUT) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
});
await new Promise(res => server.listen(0, '127.0.0.1', res));
const base = `http://127.0.0.1:${server.address().port}/`;

const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: scale });
// which application the page opens: the one it "had open last"
await context.addInitScript(a => { try { localStorage.setItem('app.last', a); } catch { /* the page falls back to the first */ } }, app);
// Nobody is watching while the page loads and runs: it does not draw every frame (in software, on a
// few cores, that is most of the time this takes). It draws when a picture is taken, below.
await context.addInitScript(() => { window.MICROFACTORY_NO_DRAW = true; });
if (init) await context.addInitScript(init);
const page = await context.newPage();
// Code the page asks the CDN for. three.js and MuJoCo's module are handed over from node_modules
// (same package, same file). The stripper of TypeScript types (sucrase) is not installed here: it
// is fetched when the CDN answers, and otherwise stood in for — every step of the folder is
// stripped by node now, and the stand-in hands back the stripped text of the source it is given.
const stripped = () => {
  const map = {};
  for (const a of readdirSync(`${ROOT}applications`)) {
    const dir = `${ROOT}applications/${a}/steps`;
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
      const src = readFileSync(`${dir}/${f}`, 'utf8');
      try { map[src] = stripTypeScriptTypes(src, { mode: 'transform' }); } catch (e) { map[src] = { error: `${a}/steps/${f}: ${e.message}` }; }
    }
  }
  return `const MAP = ${JSON.stringify(map)};
export function transform(src) {
  const out = MAP[src];
  if (out === undefined) throw new Error('this step was not in the folder when the picture was asked for');
  if (typeof out !== 'string') throw new Error(out.error);
  return { code: out };
}`;
};
const JS = { status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' } };
await page.route('https://cdn.jsdelivr.net/npm/**', async route => {
  const path = new URL(route.request().url()).pathname;
  const m = /\/npm\/((?:@[^/@]+\/)?[^/@]+)@[^/]+\/(.+)$/.exec(path);
  const local = m && join(ROOT, 'node_modules', m[1], m[2]);
  if (local && existsSync(local) && statSync(local).isFile()) return route.fulfill({ ...JS, body: readFileSync(local) });
  if (/\/npm\/sucrase@/.test(path)) {
    if (!noCdn) {
      try { const r = await route.fetch({ timeout: 8000 }); if (r.ok()) return route.fulfill({ response: r }); } catch { /* the CDN cannot be reached from here */ }
    }
    return route.fulfill({ ...JS, body: stripped() });
  }
  return noCdn ? route.abort() : route.continue();
});
const errors = [];
page.on('pageerror', e => errors.push(String(e?.message ?? e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

// ---- load ----
let failed = false;
try {
  await page.goto(base, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => document.body.classList.contains('ready'), null, { timeout: 180000 });
} catch (e) {
  const where = await page.evaluate(() => document.getElementById('loadingText')?.textContent ?? '').catch(() => '');
  console.log(`the page did not finish loading: ${String(e?.message).split('\n')[0]}${where ? ` — it was at: ${where}` : ''}`);
  for (const line of errors.slice(-6)) console.log(`  page error: ${line}`);
  failed = true;
}
const loadError = failed ? null : await page.evaluate(() => (document.getElementById('loading')?.classList.contains('failed') ? document.getElementById('loadingText').textContent : null));
if (loadError) { console.log(`the page could not load the cell: ${loadError}`); failed = true; }
const opened = failed ? null : await page.evaluate(() => document.documentElement.dataset.application ?? null);
if (!failed && opened !== app) { console.log(`the page opened '${opened}', not '${app}'`); failed = true; }

return { page, failed, errors, stop };
}
