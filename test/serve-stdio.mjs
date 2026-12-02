// The real server, for tests: `python3 viewer/serve.py --stdio` started in a
// folder and spoken to through its pipes, in the shape of an engine
// ({ ready, request(method, path, headers, bytes) -> { status, headers, body } })
// — the same shape viewer/page-engine.js has, so a test can ask both the
// same thing. Not a test itself.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { toBase64 } from '../viewer/engine-bridge.js';

const started = [];
/** Stop every server started here (call it from a test's `after`). */
export const stopServers = () => { for (const p of started.splice(0)) p.kill(); };

export function startServer(dir) {
  const proc = spawn('python3', ['viewer/serve.py', '--stdio'], { cwd: dir, env: { ...process.env, MICROFACTORY_NO_PORT_FILE: '1' } });
  started.push(proc);
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
  const waiting = new Map();          // request id -> resolve
  let buffer = '', errors = '', next = 1, dead = null;
  let readyResolve, readyReject;
  const ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
  ready.catch(() => {});              // a test that never awaits it must not crash on a server that died
  const gone = why => ({ status: 502, headers: {}, body: btoa(JSON.stringify({ error: why })) });
  const fail = why => {
    dead = why;
    readyReject(new Error(why));
    for (const resolve of waiting.values()) resolve(gone(why));
    waiting.clear();
  };
  proc.stdout.on('data', chunk => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.ready) { readyResolve(msg); continue; }
      const resolve = waiting.get(msg.id);
      if (resolve) { waiting.delete(msg.id); resolve(msg); }
    }
  });
  proc.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
  proc.on('error', e => fail(`the server could not be started: ${e.message}`));
  proc.on('exit', code => fail(`the server stopped (exit ${code})${errors ? `:\n${errors}` : ''}`));
  const request = (method, path, headers, bytes) => new Promise(resolve => {
    if (dead) return resolve(gone(dead));
    const id = next++;
    waiting.set(id, resolve);
    proc.stdin.write(JSON.stringify({ id, method, path, headers, body: bytes?.length ? toBase64(bytes) : '' }) + '\n',
      e => { if (e) { waiting.delete(id); resolve(gone(String(e.message ?? e))); } });
  });
  return { ready, request, errors: () => errors, kill: () => proc.kill() };
}

/** Write a pack ({ files: [{ path, text? | bin? }] }) out as a folder the server can run in. */
export async function writePack(dir, pack, loadBin) {
  for (const f of pack.files) {
    const full = join(dir, f.path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, 'text' in f ? f.text : await loadBin(f));
  }
}
