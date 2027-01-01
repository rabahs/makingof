/**
 * The local server: a few routes over the Library, on 127.0.0.1 only.
 *
 * This process can read every transcript on the machine and, on request,
 * spend the user's own Claude quota. So it binds to loopback, refuses any Host
 * header that is not localhost (a page on another site cannot use DNS
 * rebinding to reach it), validates every id before it touches anything, and
 * treats the one endpoint that costs money as hostile until proven otherwise.
 *
 * Served pages are the exported pages plus a small bar and a poll script
 * spliced in here; the templates on disk stay inert offline.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { AlreadyWritingError, Library, proseEstimate } from './library.ts';
import { renderLibrary } from './render.ts';

export const DEFAULT_PORT = 4747;
export const VERSION = ((): string => {
  try {
    return (JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
})();
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;

export interface ServeOptions {
  port?: number;
  open?: boolean;
  library?: Library;
  log?: (line: string) => void;
  /**
   * Start writing the prose the first time a session's page is opened. On by
   * default: the offline article reads a full point worse to a non-programmer
   * than the written one, and the reader should get the better page without
   * knowing there is a button. Uses the reader's own Claude Code login.
   */
  autoWrite?: boolean;
}

export interface RunningServer {
  url: string;
  port: number;
  close(): Promise<void>;
}

export function isLocalHost(host: string | undefined): boolean {
  return !!host && LOCAL_HOST.test(host);
}

/** Open the URL in the default browser. Best effort; the URL is always printed too. */
export function openBrowser(url: string): boolean {
  const [cmd, args] =
    process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Is something of ours already listening there? Returns its URL if so. */
export function alreadyRunning(port: number): Promise<string | undefined> {
  return new Promise((done) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/api/health', method: 'GET', timeout: 500 },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => done(/"app":"(?:makingof|aiexplainer)"/.test(body) ? `http://localhost:${port}/` : undefined));
      },
    );
    req.on('error', () => done(undefined));
    req.on('timeout', () => {
      req.destroy();
      done(undefined);
    });
    req.end();
  });
}

const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
};

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { ...HEADERS, 'Content-Type': type });
  res.end(body);
}
const html = (res: ServerResponse, body: string, status = 200) => send(res, status, 'text/html; charset=utf-8', body);
const json = (res: ServerResponse, value: unknown, status = 200) =>
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));

/** Read and discard a request body, so a client that sends one is not left hanging. */
function drain(req: IncomingMessage): Promise<void> {
  return new Promise((done) => {
    let n = 0;
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > 4096) req.destroy();
    });
    req.on('end', () => done());
    req.on('error', () => done());
    req.on('close', () => done());
    req.resume();
  });
}

/**
 * The write endpoint spends money. "POST only" is no protection: a page on any
 * site can `fetch` this origin with POST and the browser sets Host itself. So
 * the request must look like one our own page makes — a JSON content type,
 * which forces a preflight that fails without CORS headers; a matching Origin
 * when one is present; and never a cross-site fetch by the browser's own
 * account. A terminal client sends none of these and is let through.
 */
function crossSite(req: IncomingMessage): string | undefined {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json\b/i.test(type)) return 'Content-Type must be application/json';
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return 'cross-site request refused';
  const origin = req.headers.origin;
  if (origin) {
    let host: string;
    try {
      host = new URL(origin).host;
    } catch {
      return 'bad Origin';
    }
    if (host !== req.headers.host) return 'Origin does not match';
  }
  return undefined;
}

/**
 * A strip across the top of a served page, and a poll that reloads a live
 * page when the library has rebuilt it. Spliced in at serve time only.
 */
export function injectServerBar(
  page: string,
  ctx: { id: string; title: string; view: 'playback' | 'article'; builtKey: string; live: boolean; chapters: number; enriched: boolean; writing?: boolean; writeError?: string },
): string {
  const est = proseEstimate(ctx.chapters);
  const bar = `
<div id="aiexplainer-bar" style="position:sticky;top:0;z-index:50;display:flex;align-items:center;gap:1rem;padding:.45rem 1rem;font:13px/1.4 ui-sans-serif,system-ui,sans-serif;background:var(--surface-sunk,#eee);color:var(--ink-soft,#444);border-bottom:1px solid var(--rule,#ccc)">
  <a href="/" style="color:inherit;text-decoration:none;font-weight:600">&larr; Library</a>
  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">${escape(ctx.title)}</span>
  <span id="aiexplainer-live" style="display:${ctx.live ? 'inline-flex' : 'none'};align-items:center;gap:.4rem;color:var(--signal,#d2481c);font-weight:600"><span style="width:.5em;height:.5em;border-radius:50%;background:currentColor"></span>live</span>
  <a href="/s/${ctx.id}" style="color:inherit;text-decoration:${ctx.view === 'playback' ? 'underline' : 'none'}">Playback</a>
  <a href="/s/${ctx.id}/article" style="color:inherit;text-decoration:${ctx.view === 'article' ? 'underline' : 'none'}">Article${ctx.enriched ? ' &#10003;' : ''}</a>
  <button id="aiexplainer-write" type="button" ${ctx.writing ? 'disabled' : ''} style="font:inherit;padding:.25rem .6rem;border:1px solid var(--rule-strong,#bbb);border-radius:5px;background:var(--surface,#fff);color:inherit;cursor:pointer">${
    ctx.writing ? 'Writing the prose&hellip;' : ctx.enriched ? 'Rewrite the prose' : 'Write the prose'
  }${ctx.writing ? '' : ` (&asymp;${est.calls} calls, ~${est.minutes} min)`}</button>${
    ctx.writing
      ? `<span style="font-size:12px;color:var(--ink-faint,#777)">&asymp;${est.calls} calls through your Claude Code login &middot; <code>makingof serve --no-prose</code> turns this off</span>`
      : ctx.writeError
        ? `<span style="font-size:12px;color:var(--danger,#a33)">${escape(ctx.writeError)}</span>`
        : ''
  }
</div>`;
  const script = `
<script data-aiexplainer-server>
(function () {
  var id = ${JSON.stringify(ctx.id)}, key = ${JSON.stringify(ctx.builtKey)};
  var live = ${ctx.live ? 'true' : 'false'};
  var dot = document.getElementById('aiexplainer-live');
  var btn = document.getElementById('aiexplainer-write');
  function state() { return fetch('/api/s/' + id + '/state').then(function (r) { return r.json(); }); }
  function tick() {
    state().then(function (s) {
      live = !!s.live;
      if (dot) dot.style.display = live ? 'inline-flex' : 'none';
      if (s.writing && (s.writing.phase === 'choosing' || s.writing.phase === 'writing')) {
        btn.disabled = true; btn.textContent = 'Writing\\u2026 ' + s.writing.calls + '/' + s.writing.estimate;
      } else if (s.writing && s.writing.phase === 'done' && btn.disabled) {
        // The article page was the offline version; the written one is ready.
        if (${ctx.view === 'article' ? 'true' : 'false'} && !${ctx.enriched ? 'true' : 'false'}) { location.reload(); return; }
        btn.disabled = false; btn.textContent = 'Written \\u2713 \\u2014 open the Article';
      } else if (s.writing && s.writing.phase === 'failed' && btn.disabled) {
        btn.disabled = false; btn.textContent = 'Could not write: ' + (s.writing.message || 'failed');
      }
      // A rebuilt page is a new key; reload onto it. Position is saved on pagehide.
      if (${ctx.view === 'playback' ? 'true' : 'false'} && s.built && s.built.key !== key) { location.reload(); return; }
      setTimeout(tick, live || btn.disabled ? 3000 : 15000);
    }).catch(function () { setTimeout(tick, 10000); });
  }
  setTimeout(tick, live || btn.disabled ? 3000 : 15000);
  btn.addEventListener('click', function () {
    if (!confirm('This runs the model through your Claude Code login: about ' + ${est.calls} + ' calls, around ' + ${est.minutes} + ' minute' + (${est.minutes} === 1 ? '' : 's') + '. Cached answers are free. Go ahead?')) return;
    btn.disabled = true; btn.textContent = 'Starting\\u2026';
    fetch('/api/s/' + id + '/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, status: r.status, body: j }; }); })
      .then(function (r) {
        if (!r.ok) { btn.disabled = false; btn.textContent = r.body && r.body.error ? r.body.error : 'Refused (' + r.status + ')'; return; }
        setTimeout(tick, 1500);
      })
      .catch(function () { btn.disabled = false; btn.textContent = 'Could not reach the server'; });
  });
})();
</script>`;
  // The bar goes first in the body so it sits above the page's own layout.
  // Replacer functions: a title containing `$&` would otherwise be
  // interpreted by String.replace.
  const withBar = page.includes('<body>') ? page.replace('<body>', () => '<body>' + bar) : bar + page;
  return withBar.includes('</body>') ? withBar.replace('</body>', () => script + '</body>') : withBar + script;
}

function escape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export async function serve(opts: ServeOptions = {}): Promise<RunningServer> {
  const log = opts.log ?? (() => {});
  const lib = opts.library ?? new Library({ log });

  const server = createServer(async (req, res) => {
    try {
      if (!isLocalHost(req.headers.host)) return send(res, 421, 'text/plain', 'Misdirected request');
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      const method = req.method ?? 'GET';

      if (path === '/' && method === 'GET') {
        return html(
          res,
          renderLibrary({
            sessions: await lib.sessions(),
            home: lib.home,
            projectsRoot: lib.projectsRoot,
            generatedAt: new Date().toISOString(),
          }),
        );
      }
      if (path === '/api/health') return json(res, { app: 'makingof', version: VERSION });
      if (path === '/api/sessions' && method === 'GET') return json(res, await lib.sessions());

      // Everything below names a session. The id is validated before it is
      // used for anything, and never joined into a path.
      const m = path.match(/^\/(s|api\/s)\/([^/]+)(?:\/(article|state|write))?$/);
      if (!m) return send(res, 404, 'text/plain', 'Not found');
      const [, kind, id, action] = m;
      if (!SESSION_ID.test(id)) return send(res, 404, 'text/plain', 'Not found');

      if (kind === 's') {
        if (method !== 'GET') return send(res, 405, 'text/plain', 'Method not allowed');
        const page = await lib.playback(id, 'open');
        if (!page) return send(res, 404, 'text/plain', 'No such session');
        let st = await lib.state(id);
        const inProgress = (w: typeof st extends infer T ? (T extends { writing: infer W } ? W : never) : never) =>
          !!w && (w.phase === 'choosing' || w.phase === 'writing');
        // Only a real navigation by the person may start a model write. An
        // <img src="http://localhost:4747/s/<id>"> on any site sends the same
        // GET with a matching Host header; its fetch metadata gives it away.
        const dest = req.headers['sec-fetch-dest'];
        const site = req.headers['sec-fetch-site'];
        const navigation = (!dest || dest === 'document') && (!site || site === 'same-origin' || site === 'none');
        let writeError: string | undefined;
        if (opts.autoWrite !== false && navigation && st && !st.enriched && !inProgress(st.writing)) {
          // Fire and forget; the page polls and reloads itself when done. A
          // write already running for another session is simply skipped.
          try {
            await lib.write(id);
            st = await lib.state(id);
          } catch (err) {
            // Said on the page, not swallowed: 'claude is not installed' is
            // the first thing a new user needs to hear.
            writeError = err instanceof AlreadyWritingError ? undefined : err instanceof Error ? err.message : String(err);
          }
        }
        const ctx = {
          id,
          title: page.playback.session.title,
          builtKey: page.key,
          live: !!st?.live,
          chapters: page.playback.chapters.length,
          enriched: !!st?.enriched,
          writing: !!st && inProgress(st.writing),
          writeError,
        };
        if (action === 'article') {
          const art = await lib.article(id);
          if (!art) return send(res, 404, 'text/plain', 'No such session');
          return html(res, injectServerBar(art.html, { ...ctx, view: 'article' }));
        }
        if (action) return send(res, 404, 'text/plain', 'Not found');
        if (ctx.live) lib.follow(id);
        return html(res, injectServerBar(page.html, { ...ctx, view: 'playback' }));
      }

      // /api/s/:id/...
      if (action === 'state' && method === 'GET') {
        const st = await lib.state(id);
        if (st?.live) lib.follow(id);
        return st ? json(res, st) : send(res, 404, 'text/plain', 'No such session');
      }
      if (action === 'write') {
        if (method !== 'POST') return send(res, 405, 'text/plain', 'Method not allowed');
        const refused = crossSite(req);
        await drain(req);
        if (refused) return json(res, { error: refused }, refused.startsWith('Content-Type') ? 415 : 403);
        try {
          const { progress, started } = await lib.write(id);
          return json(res, progress, started ? 202 : 200);
        } catch (err) {
          if (err instanceof AlreadyWritingError) return json(res, { error: err.message }, 409);
          throw err;
        }
      }
      return send(res, 404, 'text/plain', 'Not found');
    } catch (err) {
      log(`error: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) send(res, 500, 'text/plain', 'Something went wrong; see the terminal.');
    }
  });

  const port = await listen(server, opts.port ?? DEFAULT_PORT);
  const url = `http://localhost:${port}/`;
  if (opts.open !== false) openBrowser(url);

  return {
    url,
    port,
    close: () =>
      new Promise((done) => {
        lib.close();
        server.close(() => done());
      }),
  };
}

/** Listen on the port asked for, or any free one if it is taken by something else. */
function listen(server: ReturnType<typeof createServer>, port: number): Promise<number> {
  return new Promise((done, fail) => {
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code !== 'EADDRINUSE' || port === 0) return fail(err);
      server.removeAllListeners('error');
      server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port));
    });
    server.listen(port, '127.0.0.1', () => done((server.address() as { port: number }).port));
  });
}
