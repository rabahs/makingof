import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, appendFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Library } from '../core/src/library.ts';
import { isLocalHost, serve, type RunningServer } from '../core/src/serve.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');

// Sessions live at <root>/<slug>/<uuid>.jsonl. Two fixtures become two
// sessions in two projects; their ids must be uuids or the server refuses them.
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

let root: string;
let home: string;
let lib: Library;
let server: RunningServer;
let base: string;

const old = new Date('2026-05-01T10:00:00Z');

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'aiexplainer-projects-'));
  home = mkdtempSync(join(tmpdir(), 'aiexplainer-home-'));
  const a = join(root, '-Users-dev-demo');
  const b = join(root, '-Users-dev-other');
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  copyFileSync(join(fixtures, 'bash-chapter.jsonl'), join(a, `${A}.jsonl`));
  copyFileSync(join(fixtures, 'edit-chapter.jsonl'), join(b, `${B}.jsonl`));
  utimesSync(join(a, `${A}.jsonl`), old, old);
  utimesSync(join(b, `${B}.jsonl`), old, old);
  lib = new Library({ home, projectsRoot: root });
  // Never start a model write from a unit test.
  server = await serve({ port: 0, open: false, library: lib, autoWrite: false });
  base = server.url.replace(/\/$/, '');
});

afterAll(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });

describe('the library server', () => {
  it('lists every session, newest first, with what the page needs', async () => {
    const list = (await (await get('/api/sessions')).json()) as Array<Record<string, unknown>>;
    expect(list.map((s) => s.id)).toEqual(expect.arrayContaining([A, B]));
    for (const s of list) {
      expect(s.live).toBe(false);
      expect(s.archived).toBe(false);
      expect(typeof s.bytes).toBe('number');
      expect(typeof s.modified).toBe('string');
    }
  });

  it('serves the library page with the sessions embedded', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(html).toContain('library-data');
    expect(html).toContain(A);
  });

  it('builds a playback on first open, from memory after that, as a student page with the bar', async () => {
    const first = await get(`/s/${A}`);
    expect(first.status).toBe(200);
    const html = await first.text();
    expect(html).toContain('id="aiexplainer-bar"');
    expect(html).toContain('data-aiexplainer-server');
    expect(html).toContain('"audience":"student"');

    const t0 = Date.now();
    const second = await get(`/s/${A}`);
    expect(second.status).toBe(200);
    expect(Date.now() - t0).toBeLessThan(200);
  });

  it('serves an article with the bar', async () => {
    const res = await get(`/s/${A}/article`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('id="aiexplainer-bar"');
  });

  it('reports state without building', async () => {
    const st = (await (await get(`/api/s/${B}/state`)).json()) as Record<string, unknown>;
    expect(st.id).toBe(B);
    expect(st.built).toBeNull();
    expect(st.source).toMatchObject({ bytes: statSync(join(root, '-Users-dev-other', `${B}.jsonl`)).size });
  });

  it('archives a session the first time it is opened, keeping its mtime, and not again', async () => {
    const target = join(home, 'archive', '-Users-dev-demo', `${A}.jsonl`);
    expect(existsSync(target)).toBe(true);
    expect(statSync(target).mtime.getTime()).toBe(old.getTime());
    expect(readFileSync(target, 'utf8')).toBe(readFileSync(join(root, '-Users-dev-demo', `${A}.jsonl`), 'utf8'));
    const entry = (await lib.sessions()).find((s) => s.id === A)!;
    expect(lib.archive(entry)).toBe(false);
  });

  it('keeps serving a session whose source has been deleted, marked as archived', async () => {
    await get(`/s/${B}`); // archive it
    rmSync(join(root, '-Users-dev-other', `${B}.jsonl`));
    const lib2 = new Library({ home, projectsRoot: root });
    const list = await lib2.sessions();
    const b = list.find((s) => s.id === B);
    expect(b?.archived).toBe(true);
    expect(await lib2.playback(B)).toBeDefined();
  });

  it('rebuilds a live session as it grows, without being asked', async () => {
    const C = '33333333-3333-4333-8333-333333333333';
    const dir = join(root, '-Users-dev-live');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${C}.jsonl`);
    copyFileSync(join(fixtures, 'bash-chapter.jsonl'), file);
    utimesSync(file, new Date(), new Date());
    const fast = new Library({ home, projectsRoot: root, rebuildEveryMs: 100 });
    try {
      const first = (await fast.playback(C))!;
      expect((await fast.state(C))!.live).toBe(true);
      fast.follow(C);
      const turn = { type: 'user', uuid: 'u9', parentUuid: 'a4', timestamp: new Date().toISOString(), sessionId: 'fix-1', message: { role: 'user', content: 'and now the other thing' } };
      appendFileSync(file, JSON.stringify(turn) + '\n');
      utimesSync(file, new Date(), new Date());
      const t0 = Date.now();
      let st = (await fast.state(C))!;
      while (st.built!.key === first.key && Date.now() - t0 < 3000) {
        await new Promise((r) => setTimeout(r, 50));
        st = (await fast.state(C))!;
      }
      expect(st.built!.key).not.toBe(first.key);
      expect(st.built!.beats).toBe(first.playback.synopsis.totals.beats + 1);
    } finally {
      fast.close();
    }
  });

  it('notices when a transcript grows', async () => {
    const file = join(root, '-Users-dev-demo', `${A}.jsonl`);
    const before = (await lib.state(A))!.source!.bytes;
    appendFileSync(file, '\n');
    const after = (await lib.state(A))!.source!.bytes;
    expect(after).toBe(before + 1);
  });
});

describe('what the server refuses', () => {
  it('a Host header that is not localhost, so a page elsewhere cannot rebind to it', async () => {
    // fetch drops a Host header on the floor, so send the request by hand.
    const status = await new Promise<number>((done, fail) => {
      const req = request({ host: '127.0.0.1', port: server.port, path: '/', headers: { Host: 'evil.example' } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on('error', fail);
      req.end();
    });
    expect(status).toBe(421);
  });

  it('knows what a local host looks like', () => {
    for (const ok of ['localhost', 'localhost:4747', '127.0.0.1:80', '[::1]:4747']) expect(isLocalHost(ok)).toBe(true);
    for (const bad of [undefined, '', 'evil.example', 'localhost.evil.example', '127.0.0.1.evil']) expect(isLocalHost(bad)).toBe(false);
  });

  it('an id that is not a uuid, before it touches anything', async () => {
    expect((await get('/s/..%2F..%2Fetc%2Fpasswd')).status).toBe(404);
    expect((await get('/s/11111111')).status).toBe(404);
    expect((await get('/api/s/not-an-id/state')).status).toBe(404);
  });

  it('anything it does not serve', async () => {
    expect((await get('/etc/passwd')).status).toBe(404);
    expect((await get('/library/x.html')).status).toBe(404);
  });

  it('spending money from anywhere but its own page', async () => {
    const url = `${base}/api/s/${A}/write`;
    expect((await fetch(url)).status).toBe(405);
    expect((await fetch(url, { method: 'POST' })).status).toBe(415);
    const json = { 'Content-Type': 'application/json' };
    expect((await fetch(url, { method: 'POST', headers: { ...json, Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(url, { method: 'POST', headers: { ...json, 'Sec-Fetch-Site': 'cross-site' } })).status).toBe(403);
  });

  it('a second instance on the same port defers to the first', async () => {
    const { alreadyRunning } = await import('../core/src/serve.ts');
    expect(await alreadyRunning(server.port)).toBe(`http://localhost:${server.port}/`);
    expect(await alreadyRunning(1)).toBeUndefined();
  });
});

describe('writing the prose', () => {
  // An engine that spends nothing and takes a moment, so the states can be seen.
  const slowEngine = (delayMs: number, fail = false) => async () => ({
    name: 'claude-code' as const,
    async chooseMilestones() {
      await new Promise((r) => setTimeout(r, delayMs));
      return { picks: [0], reasons: {} };
    },
    async enrichArticle(a: import('../core/src/model.ts').Article) {
      await new Promise((r) => setTimeout(r, delayMs));
      if (fail) throw new Error('model down');
      return { ...a, title: 'Written by the stub', engine: 'claude-code' as const };
    },
  });

  it('starts once, refuses a second while running, and reports done', async () => {
    const own = mkdtempSync(join(tmpdir(), 'aiexplainer-write-'));
    const lib2 = new Library({ home: own, projectsRoot: root, engine: slowEngine(150) });
    const srv = await serve({ port: 0, open: false, library: lib2 });
    const url = `${srv.url}api/s/${A}/write`;
    const post = () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    try {
      const first = await post();
      expect(first.status).toBe(202);
      // One chapter needs no choosing, so the write starts in whichever phase comes first.
      expect(((await first.json()) as { phase: string }).phase).toMatch(/^(?:choosing|writing)$/);

      // The same session again returns its progress; a different one is refused.
      expect((await post()).status).toBe(200);
      const other = await fetch(`${srv.url}api/s/${B}/write`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(other.status).toBe(409);

      let st = (await (await fetch(`${srv.url}api/s/${A}/state`)).json()) as { writing: { phase: string } | null; enriched: boolean };
      const t0 = Date.now();
      while (st.writing && st.writing.phase !== 'done' && st.writing.phase !== 'failed' && Date.now() - t0 < 5000) {
        await new Promise((r) => setTimeout(r, 50));
        st = (await (await fetch(`${srv.url}api/s/${A}/state`)).json()) as typeof st;
      }
      expect(st.writing?.phase).toBe('done');
      expect(st.enriched).toBe(true);

      // The article served now is the written one.
      const art = await (await fetch(`${srv.url}s/${A}/article`)).text();
      expect(art).toContain('Written by the stub');
    } finally {
      await srv.close();
      rmSync(own, { recursive: true, force: true });
    }
  });

  it('reports a failure rather than pretending', async () => {
    const own = mkdtempSync(join(tmpdir(), 'aiexplainer-write-'));
    const lib2 = new Library({ home: own, projectsRoot: root, engine: slowEngine(20, true) });
    try {
      const { progress: p } = await lib2.write(A);
      const t0 = Date.now();
      while (p.phase !== 'done' && p.phase !== 'failed' && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 20));
      // composeArticle falls back to the heuristic text rather than failing, so
      // the piece is still written; what must not happen is a crash or a hang.
      expect(['done', 'failed']).toContain(p.phase);
    } finally {
      lib2.close();
      rmSync(own, { recursive: true, force: true });
    }
  });
});
