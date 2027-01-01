/**
 * The install smoke: what a stranger goes through, timed.
 *
 * Pack the tarball exactly as `npm publish` would, install it into an empty
 * prefix, then run every user-facing command through the installed binary,
 * including the library server and the pages it serves. Each step records
 * its exit code and how long it took, so "easy to install" is a number.
 *
 * The server is pointed at a scratch home, so a smoke run never writes into
 * the real ~/.makingof.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface Step {
  name: string;
  ok: boolean;
  ms: number;
  /** What went wrong, or a short note worth keeping. */
  note?: string;
}

export interface InstallResult {
  steps: Step[];
  ok: boolean;
  totalMs: number;
}

interface Ran {
  code: number | null;
  out: string;
  err: string;
  ms: number;
}

function sh(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<Ran> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 180_000);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: String(e), ms: Date.now() - t0 });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, ms: Date.now() - t0 });
    });
  });
}

const lastLine = (s: string): string => s.trim().split('\n').filter(Boolean).slice(-1)[0] ?? '';

export async function installSmoke(opts: {
  repo: string;
  scratch: string;
  /** A real session id (any unambiguous prefix) to build through the installed binary. */
  sessionId: string;
  log?: (line: string) => void;
}): Promise<InstallResult> {
  const log = opts.log ?? (() => {});
  const steps: Step[] = [];
  const t0 = Date.now();
  const record = (name: string, r: Ran, ok: boolean, note?: string) => {
    steps.push({ name, ok, ms: r.ms, note: note ?? (ok ? undefined : lastLine(r.err) || lastLine(r.out) || `exit ${r.code}`) });
    log(`  ${ok ? 'ok  ' : 'FAIL'} ${name} (${(r.ms / 1000).toFixed(1)}s)${ok ? '' : `: ${steps[steps.length - 1].note}`}`);
    return ok;
  };

  const packDir = join(opts.scratch, 'pack');
  const prefix = join(opts.scratch, 'prefix');
  const home = join(opts.scratch, 'home');
  const out = join(opts.scratch, 'cli-out');
  for (const d of [packDir, prefix, home, out]) mkdirSync(d, { recursive: true });

  // 1. the tarball `npm publish` would upload
  let r = await sh('npm', ['pack', '--pack-destination', packDir], { cwd: opts.repo, timeoutMs: 300_000 });
  const tgz = readdirSync(packDir).find((f) => f.endsWith('.tgz'));
  if (!record('npm pack', r, r.code === 0 && !!tgz)) return finish();

  // 2. install into an empty prefix, as a stranger would
  r = await sh('npm', ['install', '-g', '--prefix', prefix, join(packDir, tgz!)], { timeoutMs: 300_000 });
  const bin = join(prefix, 'bin', 'makingof');
  if (!record('npm install -g <tarball>', r, r.code === 0 && existsSync(bin))) return finish();

  // The installed binary must not see this repo's own CLAUDE flags or home.
  const env = { ...process.env, MAKINGOF_HOME: home };

  // 3. the first thing anyone types
  r = await sh(bin, ['--help'], { env });
  record('makingof --help', r, r.code === 0 && /makingof/.test(r.out));

  // 4. list, and the chosen session is in it
  r = await sh(bin, ['list', '--flat'], { env });
  record('makingof list', r, r.code === 0 && r.out.includes(opts.sessionId.slice(0, 8)), r.code === 0 ? `${r.out.trim().split('\n').length} lines` : undefined);

  // 5. the short read, offline
  r = await sh(bin, ['article', opts.sessionId, '--out', out], { env, cwd: opts.scratch });
  record('makingof article <id>', r, r.code === 0 && readdirSync(out).some((f) => f.endsWith('.article.html')));

  // 6. the full playback, offline
  r = await sh(bin, ['build', opts.sessionId, '--out', out], { env, cwd: opts.scratch });
  record('makingof build <id>', r, r.code === 0 && readdirSync(out).some((f) => /^[0-9a-f-]{36}\.html$/.test(f)));

  // 7. the guidance for future sessions, shown not installed
  r = await sh(bin, ['init'], { env });
  record('makingof init', r, r.code === 0 && r.out.includes('Session playback notes'));

  // 8. the library server and the pages it serves
  await serveSmoke(bin, env, opts.sessionId, steps, log);

  return finish();

  function finish(): InstallResult {
    return { steps, ok: steps.every((s) => s.ok), totalMs: Date.now() - t0 };
  }
}

async function serveSmoke(bin: string, env: NodeJS.ProcessEnv, sessionId: string, steps: Step[], log: (l: string) => void): Promise<void> {
  const t0 = Date.now();
  // --no-prose: the smoke must never spend the user's model quota.
  const child = spawn(bin, ['serve', '--no-open', '--port', '0', '--no-prose'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));

  const push = (name: string, ok: boolean, note?: string) => {
    steps.push({ name, ok, ms: Date.now() - t0, note });
    log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${note ? `: ${note}` : ''}`);
  };

  try {
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not announce a URL: ${lastLine(err) || lastLine(out)}`)), 20_000);
      const look = () => {
        const m = out.match(/https?:\/\/[^\s]+/);
        if (m) {
          clearTimeout(timer);
          resolve(m[0]);
        }
      };
      child.stdout.on('data', look);
      child.on('close', () => {
        clearTimeout(timer);
        reject(new Error(`server exited: ${lastLine(err) || lastLine(out)}`));
      });
    });
    push('makingof serve announces a URL', true, url);

    const base = url.replace(/\/$/, '');
    const health = await fetch(`${base}/api/health`).then((r) => r.json() as Promise<{ app?: string }>);
    push('GET /api/health', health.app === 'makingof');

    const sessions = (await fetch(`${base}/api/sessions`).then((r) => r.json())) as Array<{ id: string }>;
    const full = sessions.find((s) => s.id.startsWith(sessionId))?.id;
    push('GET /api/sessions lists the session', !!full, full ? undefined : `${sessions.length} sessions, none match ${sessionId}`);

    const libraryPage = await fetch(`${base}/`);
    push('GET / (the library)', libraryPage.status === 200 && (await libraryPage.text()).includes('makingof'));

    if (full) {
      const t1 = Date.now();
      const page = await fetch(`${base}/s/${full}`);
      const body = await page.text();
      push('GET /s/<id> builds the playback', page.status === 200 && body.includes('aiexplainer-bar'), `${((Date.now() - t1) / 1000).toFixed(1)}s, ${Math.round(body.length / 1024)} KB`);

      const t2 = Date.now();
      const art = await fetch(`${base}/s/${full}/article`);
      const artBody = await art.text();
      push('GET /s/<id>/article builds the article', art.status === 200 && artBody.length > 10_000, `${((Date.now() - t2) / 1000).toFixed(1)}s, ${Math.round(artBody.length / 1024)} KB`);

      const st = (await fetch(`${base}/api/s/${full}/state`).then((r) => r.json())) as Record<string, unknown>;
      push('GET /api/s/<id>/state', typeof st === 'object' && st !== null && 'live' in st);
    }
  } catch (e) {
    push('serve', false, e instanceof Error ? e.message : String(e));
  } finally {
    child.kill('SIGINT');
    await new Promise((r) => setTimeout(r, 300));
    if (child.exitCode === null) child.kill('SIGKILL');
  }
}
