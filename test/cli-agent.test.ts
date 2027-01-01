import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';

// Agents drive makingof as often as people do. These are the promises an
// agent relies on: stdout holds exactly one JSON document under --json, the
// exit code says what happened (0 ok, 1 failed, 2 usage) and is never 0 on a
// failure, and an error names the next command to run.

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');
const fixtures = join(here, 'fixtures');
const ID = '00000000-0000-4000-8000-0000000000c1';

let home: string;
let out: string;

beforeAll(() => {
  // A machine of our own: one project holding one session.
  home = mkdtempSync(join(tmpdir(), 'makingof-cli-'));
  const project = join(home, '.claude', 'projects', '-tmp-demo');
  mkdirSync(project, { recursive: true });
  copyFileSync(join(fixtures, 'bash-chapter.jsonl'), join(project, `${ID}.jsonl`));
  out = join(home, 'out');
});

function run(...args: string[]) {
  // The repo's own tsx, by path: the working folder is a scratch home with no node_modules.
  const r = spawnSync(join(repo, 'node_modules', '.bin', 'tsx'), [join(repo, 'core/src/cli.ts'), ...args], {
    cwd: home,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, MAKINGOF_HOME: join(home, '.makingof') },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

function json(r: { stdout: string }) {
  const lines = r.stdout.trim().split('\n');
  expect(lines, 'stdout is exactly one line').toHaveLength(1);
  return JSON.parse(lines[0]) as { ok: boolean; data?: any; error?: { code: string; message: string; next?: string } };
}

describe('the command line, as an agent uses it', () => {
  it('lists sessions as data', () => {
    const r = run('list', '--json');
    expect(r.code).toBe(0);
    const doc = json(r);
    expect(doc.ok).toBe(true);
    expect(doc.data.sessions.map((s: { id: string }) => s.id)).toEqual([ID]);
  });

  it('writes an article and says where, with the human report on stderr', () => {
    const r = run('article', ID.slice(0, 8), '--json', '--out', out);
    expect(r.code).toBe(0);
    const doc = json(r);
    // The session's id is the one its records give, which need not be the file name.
    expect(doc.data).toMatchObject({ output: 'article', mode: 'overview', engine: 'heuristic' });
    expect(doc.data.path.endsWith(`${doc.data.session.id}.article.html`)).toBe(true);
    expect(existsSync(doc.data.path)).toBe(true);
    expect(existsSync(doc.data.redactionReport)).toBe(true);
    expect(r.stderr).toContain('-> ');
  });

  it('names the mode in the file and the data', () => {
    const doc = json(run('article', ID, '--mode', 'learn', '--json', '--out', out));
    expect(doc.data.mode).toBe('learn');
    expect(doc.data.path.endsWith(`${doc.data.session.id}.learn.article.html`)).toBe(true);
  });

  it('fails a missing session with exit 1, a code and the next command', () => {
    const r = run('article', 'nosuchid', '--json');
    expect(r.code).toBe(1);
    expect(json(r)).toEqual({
      ok: false,
      error: { code: 'not-found', message: 'No session file or id matching "nosuchid".', next: 'makingof list' },
    });
  });

  it('fails a usage mistake with exit 2', () => {
    for (const args of [['list', '--bogus'], ['article'], ['frobnicate'], ['article', ID, '--mode', 'nope']]) {
      const r = run(...args, '--json');
      expect(r.code, args.join(' ')).toBe(2);
      expect(json(r).error?.code).toBe('usage');
    }
  });

  it('says the same failure in words without --json, and still exits non-zero', () => {
    const r = run('article', 'nosuchid');
    expect(r.code).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('next: makingof list');
  });

  it('never opens a browser when nobody is at a terminal', () => {
    const r = run();
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('makingof doctor');
  });

  it('reports what is installed', () => {
    const doc = json(run('doctor', '--json'));
    expect(doc.data.checks.map((c: { name: string }) => c.name)).toEqual(['node', 'sessions', 'claude', 'sharp', 'ffmpeg', 'keeping', 'library']);
    expect(doc.data.checks.find((c: { name: string }) => c.name === 'sessions').ok).toBe(true);
  });

  it('never waits for an answer: init --project needs --level without a terminal', () => {
    const r = run('init', '--project', '--json');
    expect(r.code).toBe(2);
    expect(json(r).error?.message).toContain('--level stills | clips | off');
    const ok = json(run('init', '--project', '--level', 'stills', '--json'));
    expect(ok.data.level).toBe('stills');
    const note = json(run('note', '--what', 'First playable build', '--version', '1', '--json'));
    expect(note.data.entry).toMatchObject({ kind: 'iteration', version: '1', what: 'First playable build' });
  });

  it('keeps a session that Claude Code later deletes', () => {
    const kept = json(run('keep', '--all', '--json'));
    expect(kept.data.kept).toEqual([ID]);
    expect(json(run('keep', '--all', '--json')).data.unchanged).toEqual([ID]);
    // Claude Code's cleanup takes the original.
    rmSync(join(home, '.claude', 'projects', '-tmp-demo', `${ID}.jsonl`));
    const listed = json(run('list', '--json')).data.sessions;
    expect(listed).toEqual([expect.objectContaining({ id: ID, archived: true })]);
    const article = run('article', ID.slice(0, 8), '--json', '--out', join(home, 'after-cleanup'));
    expect(article.code).toBe(0);
    // Put it back for the tests after this one.
    copyFileSync(join(fixtures, 'bash-chapter.jsonl'), join(home, '.claude', 'projects', '-tmp-demo', `${ID}.jsonl`));
  });

  it('says its version, the one in package.json', () => {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(json(run('--version', '--json')).data.version).toBe(version);
  });

  it('gives its help as data', () => {
    const doc = json(run('--help', '--json'));
    expect(doc.data.usage).toContain('--json');
  });
});
