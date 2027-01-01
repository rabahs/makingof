#!/usr/bin/env tsx
/**
 * The improvement loop, in one command.
 *
 *   npm run eval                       reader contract on real sessions here, offline
 *   npm run eval -- --install          plus the install smoke through a packed tarball
 *   npm run eval -- --judge            plus a model reading each article as a non-programmer
 *   npm run eval -- --engine claude-code   judge the version worth showing anyone
 *   npm run eval -- --sessions a1b2,c3d4   choose the sessions
 *
 * Every run writes eval/results/<time>.json and eval/results/latest.md, and
 * says what changed since the previous run, so a fix can be seen to land and a
 * regression cannot hide. Nothing here reads a transcript that is not already
 * on this machine, and nothing leaves it unless --judge is asked for, which
 * sends the redacted page text to the model through the user's own login.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { composeArticle } from '../core/src/article.ts';
import { buildPlayback } from '../core/src/build.ts';
import { listSessions, resolveSession, type SessionRef } from '../core/src/discover.ts';
import { tableCell } from '../core/src/markdown.ts';
import { renderArticle, renderPage } from '../core/src/render.ts';
import { selectEngine, type EngineName } from '../core/src/story/engine.ts';
import { parseMode, profileFor } from '../core/src/modes.ts';
import type { Mode } from '../core/src/model.ts';
import { findChrome, renderPage as renderInChrome } from './chrome.ts';
import { runChecks, type Finding, type Metrics } from './checks.ts';
import { installSmoke, type InstallResult } from './install.ts';
import { judgePage, type Judgement } from './judge.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const resultsDir = join(here, 'results');

interface Args {
  /** Who the pages are written and judged for. */
  mode: Mode;
  sessions?: string[];
  engine: EngineName;
  install: boolean;
  judge: boolean;
  model?: string;
  count: number;
  images: 'keep' | 'drop';
}

function parseArgs(argv: string[]): Args {
  const a: Args = { engine: 'heuristic', install: false, judge: false, count: 6, images: 'keep', mode: 'overview' };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const next = () => argv[++i];
    if (v === '--sessions') a.sessions = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (v === '--engine') a.engine = next() as EngineName;
    else if (v === '--mode') a.mode = parseMode(next());
    else if (v === '--install') a.install = true;
    else if (v === '--judge') a.judge = true;
    else if (v === '--model') a.model = next();
    else if (v === '--count') a.count = Number(next());
    else if (v === '--no-images') a.images = 'drop';
    else throw new Error(`Unknown flag ${v}`);
  }
  return a;
}

interface SessionResult {
  id: string;
  project: string;
  title: string;
  bytes: number;
  buildMs: number;
  renderMs: number;
  findings: Finding[];
  metrics: Metrics;
  judgement?: Judgement;
  error?: string;
}

interface Run {
  at: string;
  engine: EngineName;
  mode?: Mode;
  chrome: boolean;
  sessions: SessionResult[];
  install?: InstallResult;
}

/**
 * Pick sessions worth testing: real work, not giants. One per project so a
 * single prolific project does not decide every number.
 */
async function chooseSessions(args: Args): Promise<SessionRef[]> {
  const all = await listSessions();
  if (args.sessions) {
    const chosen: SessionRef[] = [];
    for (const want of args.sessions) {
      const file = await resolveSession(want);
      const ref = all.find((s) => s.file === file);
      if (ref) chosen.push(ref);
    }
    return chosen;
  }
  const seen = new Set<string>();
  const picked: SessionRef[] = [];
  // A session still being written is a moving target, and when it is this
  // tool's own session its transcript legitimately contains the very strings
  // the checks hunt for. Same two-hour rule the byline uses.
  const settled = Date.now() - 2 * 60 * 60 * 1000;
  for (const s of all) {
    if (s.bytes < 300 * 1024 || s.bytes > 20 * 1024 * 1024) continue;
    if (s.modified.getTime() > settled) continue;
    if (seen.has(s.project)) continue;
    seen.add(s.project);
    picked.push(s);
    if (picked.length >= args.count) break;
  }
  return picked;
}

function loadUserTerms(): string[] {
  const p = join(repo, 'redact.json');
  if (!existsSync(p)) return [];
  try {
    const j = JSON.parse(readFileSync(p, 'utf8')) as { terms?: string[] };
    return j.terms ?? [];
  } catch {
    return [];
  }
}

async function evaluate(ref: SessionRef, args: Args, scratch: string, log: (l: string) => void): Promise<SessionResult> {
  const t0 = Date.now();
  const base: Omit<SessionResult, 'findings' | 'metrics' | 'buildMs' | 'renderMs'> = {
    id: ref.id,
    project: ref.project.split('/').slice(-1)[0],
    title: ref.title ?? '(untitled)',
    bytes: ref.bytes,
  };
  try {
    const { playback } = await buildPlayback({
      file: ref.file,
      redactMode: 'standard',
      images: args.images,
      engine: args.engine,
      termsFile: join(repo, 'redact.json'),
    });
    const engine = await selectEngine(args.engine, { model: args.model, cacheDir: join(repo, 'out', '.cache'), log, mode: args.mode });
    const { article } = await composeArticle(playback, engine, { log, mode: args.mode });
    const articleHtml = renderArticle(article);
    const playbackHtml = renderPage(playback);
    const buildMs = Date.now() - t0;

    const dir = join(scratch, ref.id.slice(0, 8));
    mkdirSync(dir, { recursive: true });
    const articlePath = join(dir, 'article.html');
    const playbackPath = join(dir, 'playback.html');
    writeFileSync(articlePath, articleHtml);
    writeFileSync(playbackPath, playbackHtml);
    const redactionReport = JSON.stringify({ mode: playback.redactionMode, entries: playback.redactions });

    const t1 = Date.now();
    let articleText: string | undefined;
    let articleVisible: string | undefined;
    let playbackText: string | undefined;
    let articleErrors: string[] | undefined;
    let playbackErrors: string[] | undefined;
    if (findChrome()) {
      const a = await renderInChrome(articlePath, dir);
      // What a reader actually sees, for the judge; the checks keep the full
      // text so a leak behind a fold still counts.
      const av = await renderInChrome(articlePath, dir, { visibleOnly: true });
      const p = await renderInChrome(playbackPath, dir);
      articleText = a.text;
      articleVisible = av.text;
      writeFileSync(join(dir, 'article.visible.txt'), av.text);
      playbackText = p.text;
      articleErrors = a.errors;
      playbackErrors = p.errors;
      writeFileSync(join(dir, 'article.txt'), a.text);
      writeFileSync(join(dir, 'playback.txt'), p.text);
    }
    const renderMs = Date.now() - t1;

    const { findings, metrics } = runChecks({
      playback,
      article,
      articleHtml,
      playbackHtml,
      articleText,
      articleVisibleText: articleVisible,
      playbackText,
      articleErrors,
      playbackErrors,
      redactionReport,
      userTerms: loadUserTerms(),
    });

    let judgement: Judgement | undefined;
    if (args.judge && articleVisible) {
      log(`  asking a reader to judge ${ref.id.slice(0, 8)}…`);
      judgement = await judgePage(articleVisible, { model: args.model, cacheDir: join(resultsDir, '.judge-cache'), log, persona: profileFor(args.mode).judge });
    }

    return { ...base, buildMs, renderMs, findings, metrics, judgement };
  } catch (err) {
    return {
      ...base,
      buildMs: Date.now() - t0,
      renderMs: 0,
      findings: [{ check: 'builds-at-all', severity: 'fail', evidence: err instanceof Error ? err.message : String(err), view: 'both' }],
      metrics: {} as Metrics,
      error: err instanceof Error ? (err.stack ?? err.message) : String(err),
    };
  }
}

function previousRun(): Run | undefined {
  if (!existsSync(resultsDir)) return undefined;
  const files = readdirSync(resultsDir).filter((f) => /^\d{4}-.*\.json$/.test(f)).sort();
  const last = files[files.length - 1];
  if (!last) return undefined;
  try {
    return JSON.parse(readFileSync(join(resultsDir, last), 'utf8')) as Run;
  } catch {
    return undefined;
  }
}

function tally(run: Run): Map<string, number> {
  const m = new Map<string, number>();
  for (const s of run.sessions) for (const f of s.findings) m.set(`${f.severity}:${f.check}`, (m.get(`${f.severity}:${f.check}`) ?? 0) + 1);
  return m;
}

function markdown(run: Run, prev?: Run): string {
  const L: string[] = [];
  const fails = run.sessions.reduce((n, s) => n + s.findings.filter((f) => f.severity === 'fail').length, 0);
  const warns = run.sessions.reduce((n, s) => n + s.findings.filter((f) => f.severity === 'warn').length, 0);
  L.push(`# makingof eval — ${run.at}${run.mode && run.mode !== 'overview' ? ` — mode ${run.mode}` : ''}`);
  L.push('');
  L.push(`Engine: **${run.engine}** · Chrome: ${run.chrome ? 'yes' : 'no (DOM checks skipped)'} · Sessions: ${run.sessions.length} · **${fails} failures**, ${warns} warnings`);
  L.push('');

  if (run.install) {
    L.push(`## Install smoke — ${run.install.ok ? 'passed' : 'FAILED'} in ${(run.install.totalMs / 1000).toFixed(1)}s`);
    L.push('');
    L.push('| Step | Result | Time | Note |');
    L.push('|---|---|---|---|');
    for (const s of run.install.steps) L.push(`| ${s.name} | ${s.ok ? 'ok' : '**FAIL**'} | ${(s.ms / 1000).toFixed(1)}s | ${s.note ?? ''} |`);
    L.push('');
  }

  L.push('## Sessions');
  L.push('');
  L.push('| Session | Project | Size | Build | Render | Fails | Warns | Milestones | Weak headings | Mis-shown cmds | Jargon/1k | Judge |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const s of run.sessions) {
    const m = s.metrics;
    const nf = s.findings.filter((f) => f.severity === 'fail').length;
    const nw = s.findings.filter((f) => f.severity === 'warn').length;
    L.push(
      `| ${s.id.slice(0, 8)} | ${s.project} | ${(s.bytes / 1024 / 1024).toFixed(1)} MB | ${(s.buildMs / 1000).toFixed(1)}s | ${(s.renderMs / 1000).toFixed(1)}s | ${nf} | ${nw} | ${m.sections ?? '-'} | ${m.weakHeadings ?? '-'}/${m.sections ?? '-'} | ${m.misclassifiedCommands ?? '-'}/${m.commandBeats ?? '-'} | ${m.jargonPer1000 ?? '-'} | ${s.judgement ? `${s.judgement.overall}/5` : '-'} |`,
    );
  }
  L.push('');

  const byCheck = new Map<string, Array<{ s: SessionResult; f: Finding }>>();
  for (const s of run.sessions) for (const f of s.findings) {
    const k = `${f.severity}:${f.check}`;
    if (!byCheck.has(k)) byCheck.set(k, []);
    byCheck.get(k)!.push({ s, f });
  }
  const order = [...byCheck.entries()].sort((a, b) => (a[0].startsWith('fail') === b[0].startsWith('fail') ? b[1].length - a[1].length : a[0].startsWith('fail') ? -1 : 1));
  if (order.length) {
    L.push('## Findings, most common first');
    L.push('');
    for (const [k, list] of order) {
      const [sev, check] = k.split(':');
      L.push(`### ${sev === 'fail' ? 'FAIL' : 'warn'} · ${check} · ${list.length} across ${new Set(list.map((x) => x.s.id)).size} sessions`);
      L.push('');
      for (const { s, f } of list.slice(0, 8)) L.push(`- \`${s.id.slice(0, 8)}\` ${f.view}: ${tableCell(f.evidence)}`);
      if (list.length > 8) L.push(`- … ${list.length - 8} more`);
      L.push('');
    }
  }

  const judged = run.sessions.filter((s) => s.judgement);
  if (judged.length) {
    L.push('## What a reader said');
    L.push('');
    L.push('| Session | Asked | Came out | Why | Plain | Trust | Overall |');
    L.push('|---|---|---|---|---|---|---|');
    for (const s of judged) {
      const j = s.judgement!;
      L.push(`| ${s.id.slice(0, 8)} | ${j.scores.what_was_asked} | ${j.scores.what_came_out} | ${j.scores.why_each_step} | ${j.scores.plain_english} | ${j.scores.trust} | **${j.overall}** |`);
    }
    L.push('');
    for (const s of judged) {
      const j = s.judgement!;
      L.push(`### ${s.id.slice(0, 8)} · ${s.title}`);
      L.push('');
      L.push(`- **Change this first:** ${j.one_change}`);
      L.push(`- **Weakest:** "${j.weakest.quote}" — ${j.weakest.why}`);
      L.push(`- **Strongest:** "${j.strongest.quote}" — ${j.strongest.why}`);
      if (j.unexplained_jargon.length) L.push(`- **Unexplained jargon:** ${j.unexplained_jargon.join(', ')}`);
      for (const q of j.machine_noise) L.push(`- **Reads as machine noise:** "${q}"`);
      for (const q of j.unsupported_claims) L.push(`- **Unsupported:** "${q}"`);
      for (const q of j.still_unknown) L.push(`- **Still unknown:** ${q}`);
      L.push('');
    }
  }

  if (prev) {
    const a = tally(prev);
    const b = tally(run);
    const keys = new Set([...a.keys(), ...b.keys()]);
    const lines: string[] = [];
    for (const k of [...keys].sort()) {
      const was = a.get(k) ?? 0;
      const now = b.get(k) ?? 0;
      if (was !== now) lines.push(`- ${k}: ${was} → ${now}${now < was ? ' ✓' : ' ✗'}`);
    }
    L.push(`## Since the previous run (${prev.at}, ${prev.engine})`);
    L.push('');
    L.push(lines.length ? lines.join('\n') : 'No change in findings.');
    L.push('');
  }
  return L.join('\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const log = (line: string) => process.stderr.write(`${line}\n`);
  const at = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const scratch = join(resultsDir, 'pages', at);
  mkdirSync(scratch, { recursive: true });

  const chrome = !!findChrome();
  if (!chrome) log('No Chrome found: pages will be built but not rendered, so DOM checks are skipped.');

  const refs = await chooseSessions(args);
  if (refs.length === 0) throw new Error('No sessions to evaluate.');
  log(`Evaluating ${refs.length} sessions with the ${args.engine} engine:`);
  for (const r of refs) log(`  ${r.id.slice(0, 8)}  ${(r.bytes / 1024 / 1024).toFixed(1).padStart(5)} MB  ${r.project.split('/').slice(-1)[0]}  ${r.title ?? ''}`);

  const prev = previousRun();
  const run: Run = { at, engine: args.engine, mode: args.mode, chrome, sessions: [] };

  for (const ref of refs) {
    log(`\n${ref.id.slice(0, 8)} ${ref.title ?? ''}`);
    const res = await evaluate(ref, args, scratch, log);
    run.sessions.push(res);
    const nf = res.findings.filter((f) => f.severity === 'fail').length;
    const nw = res.findings.filter((f) => f.severity === 'warn').length;
    log(`  built ${(res.buildMs / 1000).toFixed(1)}s, rendered ${(res.renderMs / 1000).toFixed(1)}s · ${nf} fail, ${nw} warn${res.error ? ` · ERROR ${res.error.split('\n')[0]}` : ''}`);
    for (const f of res.findings) log(`    ${f.severity.toUpperCase().padEnd(4)} ${f.check} [${f.view}] ${f.evidence}`);
  }

  if (args.install) {
    log('\nInstall smoke:');
    run.install = await installSmoke({ repo, scratch: join(scratch, 'install'), sessionId: refs[0].id.slice(0, 8), log });
  }

  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(join(resultsDir, `${at}.json`), JSON.stringify(run, null, 2));
  const md = markdown(run, prev);
  writeFileSync(join(resultsDir, 'latest.md'), md);
  log(`\nWrote eval/results/${at}.json and eval/results/latest.md`);
  console.log(md);
}

main().catch((err: unknown) => {
  console.error(`eval failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  process.exitCode = 1;
});
