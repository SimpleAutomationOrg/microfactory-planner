// How a page with no server behind it reaches its engine: a fetch() that
// hands the page's requests for the cell to an engine object
// ({ request(method, path, headers, bytes) -> { status, headers, body } },
// viewer/page-engine.js) and leaves everything else on the network. No DOM
// in here — it runs under node as well, where the tests drive it, also
// against the real server (python3 viewer/serve.py --stdio speaks the same
// requests through its pipes). viewer/share.js is what uses it.

// ---- bytes <-> base64, in pieces (a mesh is megabytes) ----
export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromBase64(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// Which requests go to the engine, and as what path.
//
// The viewer is written for a page at /viewer/ of the repository, so
// '../cell_fr3/robot.json' and '/__steps' are repository paths. Relative
// addresses are read that way wherever the artifact itself is hosted. Only
// the page's own shipped files (viewer/*.js) and other hosts (the CDN,
// blob: and data: addresses) stay on the network.
//
// Returns the repository path (with its query), or null for "not ours".
// `pageUrl` is the address of the artifact's page (document.baseURI).
export function repoPath(input, pageUrl) {
  const s = typeof input === 'string' ? input : (input?.url ?? String(input));
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) {                           // a relative address, as written in the viewer
    const u = new URL(s, 'http://microfactory.local/viewer/');
    return u.pathname + u.search;
  }
  const u = new URL(s), page = new URL(pageUrl);
  if (u.protocol !== page.protocol || u.host !== page.host) return null;       // another host, a blob, data
  const pageDir = new URL('.', page).pathname;                     // where the artifact's page is
  const parent = pageDir.replace(/[^/]+\/$/, '');
  let p = u.pathname;
  if (p.startsWith(pageDir)) {
    const rel = p.slice(pageDir.length);
    if (/^viewer\/[\w.-]+\.js$/.test(rel) || rel === '' || rel === 'index.html') return null;   // shipped with the page
    p = '/' + rel;
  } else if (parent !== '/' && p.startsWith(parent)) p = '/' + p.slice(parent.length);   // '../x' from the page
  return p + u.search;
}

const aborted = () => {
  const e = new Error('The request was aborted.');
  e.name = 'AbortError';
  return e;
};

// A fetch() for the page: requests for the cell are answered by the engine,
// everything else by `real` (the browser's own fetch).
export function engineFetch(engine, real, { pageUrl }) {
  return async (input, init = {}) => {
    const path = repoPath(input, pageUrl);
    if (path === null) return real(input, init);
    const req = typeof input === 'string' || input instanceof URL ? null : input;
    const signal = init.signal ?? req?.signal;
    if (signal?.aborted) throw aborted();
    const headers = {};
    new Headers(init.headers ?? req?.headers ?? {}).forEach((v, k) => { headers[k] = v; });
    const method = (init.method ?? req?.method ?? 'GET').toUpperCase();
    let body = init.body ?? null;
    if (body == null && req && !['GET', 'HEAD'].includes(method)) body = await req.arrayBuffer();
    let bytes = null;
    if (typeof body === 'string') bytes = new TextEncoder().encode(body);
    else if (typeof Blob !== 'undefined' && body instanceof Blob) bytes = new Uint8Array(await body.arrayBuffer());
    else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
    else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    const answer = await new Promise((resolve, reject) => {
      const onAbort = () => reject(aborted());
      signal?.addEventListener('abort', onAbort, { once: true });
      engine.request(method, path, headers, bytes).then(r => { signal?.removeEventListener('abort', onAbort); resolve(r); });
    });
    const data = answer.body ? fromBase64(answer.body) : new Uint8Array(0);
    const noBody = [204, 205, 304].includes(answer.status) || method === 'HEAD';
    return new Response(noBody ? null : data, { status: answer.status, headers: answer.headers ?? {} });
  };
}
