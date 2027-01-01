#!/usr/bin/env node
/**
 * makingof CLI.
 *
 *   makingof list                       what sessions exist on this machine
 *   makingof build <file|session-id>    render a watchable playback page
 *   makingof dump  <file|session-id>    write the intermediate JSON
 */

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlayback } from './build.ts';
import { resolvePolicy, type ImageMode } from './policy.ts';
import { Library, libraryHome } from './library.ts';
import { alreadyRunning, DEFAULT_PORT, openBrowser, serve, VERSION } from './serve.ts';
import type { Article, Mode, Playback } from './model.ts';
import { modeForAudience, MODE_IDS, parseMode, profileFor } from './modes.ts';
import { listAllSessions, listSessions, projectsRoot, resolveSession, sessionsForProject } from './discover.ts';
import { archiveRoot } from './home.ts';
import { claudeRetentionDays, keepSessions, sessionsOfProject } from './keep.ts';
import type { RedactMode } from './redact.ts';
import { composeArticle, readingMinutes } from './article.ts';
import { chapterDigest } from './teach.ts';
import { renderArticle, renderCastPage, renderPage, type CastPage } from './render.ts';
import { buildSeries } from './series.ts';
import { castCaptions, castEvents, castLines, toAsciicast, toWebVTT } from './terminal.ts';
import { selectEngine, type EngineName, type EngineOptions } from './story/engine.ts';
import { claudeCliVersion } from './story/claude-code.ts';
import { scopePlayback } from './scope.ts';
import { trimLabel } from './media.ts';
import { SSGS, type Ssg } from './ssg.ts';
import { acceptPost, addMedia, createPost, diffPost, readDigest, renderPost, updatePost, verifyPost, type VerifyReport } from './post.ts';
import { writeStory } from './story/writer.ts';
import type { ClaudeCodeEngine } from './story/claude-code.ts';
import { loadTerms, Redactor } from './redact.ts';
import { readNotes } from './record.ts';
import { articleToMarkdown, frontmatterBlock, markdownToHtml, staticPage } from './markdown.ts';
import { addNote, initProject, projectRoot, setProjectKeep, type NoteEntry, type RecordLevel } from './record.ts';
import { createInterface } from 'node:readline/promises';

/**
 * Agents drive this command as often as people do. A failure carries a short
 * code and the next command worth running, and exits 2 for a usage mistake
 * and 1 for anything else; never 0.
 */
class CliError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly next?: string,
    readonly exit = 1,
  ) {
    super(message);
  }
}

function usageError(message: string): CliError {
  return new CliError(message, 'usage', 'makingof --help', 2);
}

/** With --json, stdout carries one JSON document and what a person reads goes to stderr. */
let jsonMode = false;

/** A session by path, id or id prefix, failing with the command that lists them. */
async function sessionFile(target: string): Promise<string> {
  try {
    return await resolveSession(target);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError(message, /matches \d+ sessions/.test(message) ? 'ambiguous' : 'not-found', 'makingof list');
  }
}

/** The prose engine, failing with the command that says what is missing. */
async function engineFor(name: EngineName, opts: EngineOptions) {
  try {
    return await selectEngine(name, opts);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliError(message, /not found/.test(message) ? 'engine-missing' : 'usage', 'makingof doctor', /Unknown engine/.test(message) ? 2 : 1);
  }
}

interface Flags {
  out: string;
  redact: RedactMode;
  images: ImageMode;
  engine: EngineName;
  share: boolean;
  terms?: string;
  /** serve: the port to listen on; any free one if it is taken. */
  port?: number;
  /** serve: do not open the browser. */
  noOpen: boolean;
  /** serve: do not write the prose when a page is opened. */
  noProse: boolean;
  /** Tell only part of the session: a chapter number or a date (scope.ts). */
  from?: string;
  to?: string;
  /** article: html (the interactive page), md, or folder (md, a static page and the data). */
  format: 'html' | 'md' | 'folder';
  /** List every session in one table instead of grouping by project. */
  flat: boolean;
  /** Who the page is for (modes.ts). Absent means the overview. */
  mode?: Mode;
  /** init --project: how much the project's agents keep. */
  level?: RecordLevel | 'never';
  /** note: the entry. */
  note: { what?: string; why?: string; version?: string; kind?: NoteEntry['kind'] };
  /** note: files; story and update: folders of stills and clips. */
  media: string[];
  /** story: seconds a clip is cut to. */
  clip?: number;
  voicePrompt?: string;
  /** verify: accepted sections allowed to change. */
  revise: string[];
  /** media: ids to prepare. */
  add: string[];
  againstAccepted: boolean;
  siteUrl?: string;
  ssg?: Ssg;
  siteRoot?: string;
  slug?: string;
  force: boolean;
  disclosure: boolean;
  prompts: boolean;
  credit: boolean;
  model?: string;
}

function parseFlags(argv: string[]): { positionals: string[]; flags: Flags } {
  const flags: Flags = {
    out: 'out',
    format: 'html',
    redact: 'standard',
    images: 'keep',
    engine: 'heuristic',
    share: false,
    noOpen: false,
    noProse: false,
    flat: false,
    note: {},
    media: [],
    revise: [],
    add: [],
    againstAccepted: false,
    disclosure: true,
    force: false,
    prompts: true,
    credit: true,
  };
  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) throw usageError(`Flag ${arg} needs a value.`);
      return v;
    };
    if (arg === '--out') flags.out = next();
    else if (arg === '--from') flags.from = next();
    else if (arg === '--to') flags.to = next();
    else if (arg === '--format') {
      const v = next();
      if (v !== 'html' && v !== 'md' && v !== 'folder') throw usageError('--format must be html, md or folder');
      flags.format = v;
    }
    else if (arg === '--redact') flags.redact = next() as RedactMode;
    else if (arg === '--images') flags.images = next() as ImageMode;
    else if (arg === '--engine') flags.engine = next() as EngineName;
    else if (arg === '--model') flags.model = next();
    else if (arg === '--terms') flags.terms = next();
    else if (arg === '--share') flags.share = true;
    else if (arg === '--no-images') flags.images = 'drop';
    else if (arg === '--flat') flags.flat = true;
    else if (arg === '--mode') {
      try {
        flags.mode = parseMode(next());
      } catch (err) {
        throw usageError(err instanceof Error ? err.message : String(err));
      }
    }
    else if (arg === '--json') { /* read in main, before anything prints */ }
    else if (arg === '--for') {
      // The older flag, kept so scripts and habits keep working.
      const who = next();
      if (who !== 'student' && who !== 'reader') throw usageError('--for must be student or reader (or use --mode)');
      flags.mode = modeForAudience(who);
    }
    else if (arg === '--no-open') flags.noOpen = true;
    else if (arg === '--no-prose') flags.noProse = true;
    else if (arg === '--port') {
      const n = Number(next());
      if (!Number.isInteger(n) || n < 0 || n > 65535) throw usageError('--port must be a number from 0 to 65535');
      flags.port = n;
    }
    else if (arg === '--install' || arg === '--project' || arg === '--all' || arg === '--stop') { /* read by the command */ }
    else if (arg === '--level') {
      const v = next();
      if (v !== 'stills' && v !== 'clips' && v !== 'off' && v !== 'never') throw usageError('--level must be stills, clips, off or never');
      flags.level = v as RecordLevel | 'never';
    }
    else if (arg === '--what') flags.note.what = next();
    else if (arg === '--why') flags.note.why = next();
    else if (arg === '--version') flags.note.version = next();
    else if (arg === '--media') flags.media.push(next());
    else if (arg === '--clip') {
      const n = Number(next());
      if (!Number.isFinite(n) || n <= 0) throw usageError('--clip must be a number of seconds');
      flags.clip = n;
    }
    else if (arg === '--voice-prompt') flags.voicePrompt = next();
    else if (arg === '--revise') flags.revise.push(next());
    else if (arg === '--add') flags.add.push(next());
    else if (arg === '--against-accepted') flags.againstAccepted = true;
    else if (arg === '--site-url') flags.siteUrl = next();
    else if (arg === '--ssg') {
      const v = next() as Ssg;
      if (!SSGS.includes(v)) throw usageError(`--ssg must be one of: ${SSGS.join(', ')}`);
      flags.ssg = v;
    }
    else if (arg === '--site-root') flags.siteRoot = next();
    else if (arg === '--slug') flags.slug = next();
    else if (arg === '--force') flags.force = true;
    else if (arg === '--no-disclosure') flags.disclosure = false;
    else if (arg === '--no-prompts') flags.prompts = false;
    else if (arg === '--no-credit') flags.credit = false;
    else if (arg === '--decision') flags.note.kind = 'decision';
    else if (arg === '--fix') flags.note.kind = 'fix';
    else if (arg.startsWith('-')) throw usageError(`Unknown flag: ${arg}`);
    else positionals.push(arg);
  }

  // The same resolver the build uses, so the CLI cannot disagree with it.
  const policy = resolvePolicy({
    redact: flags.redact,
    images: flags.images,
    share: flags.share,
  });
  flags.redact = policy.redact;
  flags.images = policy.images;

  return { positionals, flags };
}

/**
 * Say when a session is still being written.
 *
 * Building the same session an hour apart gave 87 chapters and then 119. That
 * is not a bug, but a reader who is not told will take a snapshot of work in
 * progress for a finished account.
 */
function warnIfLive(session: { stillOpen?: boolean; ageMinutes?: number }): void {
  if (!session.stillOpen) return;
  process.stderr.write(
    `  note: this session is still being written — last step ${session.ageMinutes}m ago, ` +
      `so this is a snapshot\n`,
  );
}

function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}

function human(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let n = bytes;
  let u = 0;
  while (n >= 1024 && u < units.length - 1) {
    n /= 1024;
    u++;
  }
  return `${n.toFixed(n < 10 && u > 0 ? 1 : 0)} ${units[u]}`;
}

function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

async function cmdList(flags: Flags): Promise<unknown> {
  const sessions = await listAllSessions();
  const data = {
    sessions: sessions.map((s) => ({
      id: s.id,
      project: s.project.split('/').slice(-1)[0],
      title: s.title ?? null,
      modified: s.modified.toISOString(),
      bytes: s.bytes,
      subagents: s.subagents,
      archived: Boolean(s.archived),
    })),
  };
  if (sessions.length === 0) {
    console.log('No Claude Code sessions found under ~/.claude/projects.');
    return data;
  }

  const rows = sessions.map((s) => ({
    date: s.modified.toISOString().slice(0, 10),
    size: human(s.bytes),
    project: s.project.split('/').slice(-1)[0],
    title: (s.title ?? '(untitled)').slice(0, 48),
    sub: [s.subagents ? `${s.subagents} sub` : '', s.archived ? 'archived' : ''].filter(Boolean).join(' '),
    id: s.id.slice(0, 8),
    bytes: s.bytes,
  }));

  // One set of widths for every group, so the whole listing reads as a single
  // table rather than a stack of unrelated ones.
  const w = (k: 'date' | 'size' | 'title' | 'sub' | 'project') =>
    Math.max(...rows.map((r) => r[k].length), k.length);
  const pad = (v: string, n: number) => v.padEnd(n);

  const total = `\n${plural(sessions.length, 'session')}, ${human(sessions.reduce((n, s) => n + s.bytes, 0))} total.`;

  if (flags.flat) {
    const header = `${pad('DATE', w('date'))}  ${pad('SIZE', w('size'))}  ${pad('PROJECT', w('project'))}  ${pad('TITLE', w('title'))}  ${pad('AGENTS', w('sub'))}  ID`;
    console.log(header);
    console.log('-'.repeat(header.length));
    for (const r of rows) {
      console.log(
        `${pad(r.date, w('date'))}  ${pad(r.size, w('size'))}  ${pad(r.project, w('project'))}  ${pad(r.title, w('title'))}  ${pad(r.sub, w('sub'))}  ${r.id}`,
      );
    }
    console.log(total);
    return data;
  }

  // Sessions arrive newest first, so a project's first appearance is also its
  // most recent activity: insertion order is the order to print.
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const g = groups.get(r.project);
    if (g) g.push(r);
    else groups.set(r.project, [r]);
  }

  for (const [project, own] of groups) {
    const bytes = own.reduce((n, r) => n + r.bytes, 0);
    console.log(`\n${project}  ·  ${plural(own.length, 'session')}, ${human(bytes)}`);
    for (const r of own) {
      console.log(
        `  ${pad(r.date, w('date'))}  ${pad(r.size, w('size'))}  ${pad(r.title, w('title'))}  ${pad(r.sub, w('sub'))}  ${r.id}`,
      );
    }
  }

  console.log(total);
  const many = [...groups.values()].filter((g) => g.length > 1).length;
  if (many) {
    console.log(
      `Told as one story: makingof series <project>  (${plural(many, 'project')} here ${many === 1 ? 'has' : 'have'} more than one session)`,
    );
  }
  return data;
}

type Output = 'playback' | 'article' | 'dump';

/**
 * Write the local record of what redaction removed.
 *
 * Every output gets one. The article is the most shareable thing this tool
 * produces, so shipping it with no account of what was taken out — which is
 * what happened before — was exactly backwards.
 */
function writeRedactionReport(stem: string, playback: Playback): string {
  const path = `${stem}.redactions.json`;
  writeFileSync(
    path,
    JSON.stringify(
      {
        mode: playback.redactionMode,
        total: playback.redactions.reduce((n, r) => n + r.count, 0),
        entries: playback.redactions,
      },
      null,
      2,
    ),
  );
  return path;
}

/** The playback narrowed to --from/--to, failing as a usage mistake when the bounds are wrong. */
function scoped<T extends Playback>(playback: T, flags: Flags): T {
  if (!flags.from && !flags.to) return playback;
  try {
    const s = scopePlayback(playback, { from: flags.from, to: flags.to }) as T;
    process.stderr.write(`  telling chapters ${s.scope!.fromChapter}–${s.scope!.toChapter} of ${s.scope!.of}\n`);
    return s;
  } catch (err) {
    throw usageError(err instanceof Error ? err.message : String(err));
  }
}

/** Choose milestones, write the prose, render. Shared by `article` and `series`. */
async function writeArticle(
  playback: Playback,
  flags: Flags,
  outDir: string,
  stem: string,
  sources?: Array<{ id: string; title: string; startedAt: string }>,
): Promise<{ path: string; report: string; article: Article; picks?: number[] }> {
  const log = (line: string) => process.stderr.write(`${line}\n`);
  const engine = await engineFor(flags.engine, {
    model: flags.model,
    cacheDir: join(outDir, '.cache'),
    mode: flags.mode,
    log,
  });
  const { article, picks } = await composeArticle(playback, engine, { sources, log, mode: flags.mode });

  // The overview keeps the name every earlier page had; another mode says which it is.
  const base = `${stem}${flags.mode && flags.mode !== 'overview' ? `.${flags.mode}` : ''}`;
  let path: string;
  if (flags.format === 'html') {
    path = `${base}.article.html`;
    writeFileSync(path, renderArticle(article));
  } else {
    path = writeArticleFolder(article, base, flags.format);
  }
  const report = writeRedactionReport(stem, playback);
  // renderArticle recomputes reading time from the rendered body; report that.
  return { path, report, article: { ...article, readingMinutes: readingMinutes(article) }, picks };
}

/** What an agent needs to know about an article it just asked for. */
function articleFacts(article: Article, playback: Playback, path: string, report: string) {
  return {
    output: 'article' as const,
    path,
    redactionReport: report,
    mode: article.mode ?? 'overview',
    engine: article.engine,
    title: article.title,
    standfirst: article.standfirst,
    readingMinutes: article.readingMinutes,
    milestones: article.sections.length,
    session: { id: playback.session.id, stillOpen: Boolean(playback.session.stillOpen) },
  };
}

/**
 * The article as a folder: article.md with its images under media/, and for
 * --format folder a page with no script (index.html) and the data behind it
 * (article.json), for a site generator or anyone who wants to rework it.
 */
function writeArticleFolder(article: Article, base: string, format: 'md' | 'folder'): string {
  const dir = base;
  mkdirSync(join(dir, 'media'), { recursive: true });
  const doc = articleToMarkdown({ ...article, readingMinutes: readingMinutes(article) });
  for (const a of doc.assets) writeFileSync(join(dir, a.path), a.bytes);
  const mdPath = join(dir, 'article.md');
  writeFileSync(mdPath, `${frontmatterBlock(doc.frontmatter)}\n${doc.body}`);
  if (format === 'md') return mdPath;
  writeFileSync(join(dir, 'index.html'), staticPage({ title: doc.title, description: doc.description, bodyHtml: markdownToHtml(doc.body) }));
  writeFileSync(join(dir, 'article.json'), JSON.stringify(article, null, 2));
  return join(dir, 'index.html');
}

function reportArticle(
  article: Article,
  playback: Playback,
  path: string,
  picks?: number[],
): void {
  console.log(`${article.title}`);
  console.log(`  ${article.standfirst}`);
  console.log(
    `  ${article.readingMinutes} min read · ${plural(article.sections.length, 'milestone')} · ${plural(article.decisions.length, 'decision')} · ${plural(article.takeaways.length, 'takeaway')}`,
  );
  console.log(
    `  distilled from ${plural(playback.chapters.length, 'chapter')} and ${plural(playback.synopsis.totals.beats, 'step')} · written by ${article.engine}`,
  );
  if (picks) {
    console.log(`  milestones chosen by ${article.engine}: ${picks.map((i) => `#${playback.chapters[i].index}`).join(' ')}`);
  }
  console.log(`  -> ${path} (${human(Buffer.byteLength(readFileSync(path)))})`);
  warnIfLive(article.session);
}

/**
 * Write one asciicast per chapter that ran commands.
 *
 * The format is the one asciinema uses, so these files play in
 * asciinema-player, convert to a GIF with `agg`, and can feed a video
 * pipeline, none of which we have to build.
 */
async function cmdCast(target: string, flags: Flags): Promise<unknown> {
  const file = await sessionFile(target);
  const { playback: whole } = await buildPlayback({
    file,
    redactMode: flags.redact,
    images: 'drop',
    engine: 'heuristic',
    share: flags.share,
    mode: flags.mode,
    termsFile: flags.terms ?? resolve('redact.json'),
  });
  const playback = scoped(whole, flags);

  const outDir = join(resolve(flags.out), 'casts', playback.session.id);
  mkdirSync(outDir, { recursive: true });

  const prompt = `~/${playback.session.projectName} $ `;
  const page: CastPage = { project: playback.session.projectName, totalCommands: 0, casts: [] };

  let written = 0;
  let totalMs = 0;
  for (const chapter of playback.chapters) {
    const lines = castLines(chapter);
    if (lines.length === 0) continue;

    const name = `ch${String(chapter.index).padStart(3, '0')}.cast`;
    writeFileSync(
      join(outDir, name),
      toAsciicast(lines, {
        title: `${playback.session.projectName} · ${chapter.title}`,
        prompt,
      }),
    );

    // WebVTT beside the cast: the same cues a video player or YouTube wants,
    // and the script a narrator would read.
    const captions = castCaptions(lines, prompt);
    writeFileSync(join(outDir, name.replace('.cast', '.vtt')), toWebVTT(captions));

    const { events, duration: secs } = castEvents(lines, prompt);
    totalMs += secs * 1000;
    page.totalCommands += lines.length;
    page.casts.push({
      index: chapter.index,
      title: chapter.title,
      commands: lines.length,
      duration: secs,
      events,
      captions,
    });

    written++;
    if (written <= 5) {
      console.log(`  ${name}  ${String(lines.length).padStart(3)} commands  ${duration(secs * 1000)}`);
    }
  }
  if (written > 5) console.log(`  … and ${written - 5} more`);

  const pagePath = join(outDir, 'index.html');
  writeFileSync(pagePath, renderCastPage(page));

  console.log('');
  console.log(`${written} casts -> ${outDir}`);
  console.log(`  ${duration(totalMs)} of replay in total`);
  console.log(`  player -> ${pagePath}`);
  console.log(`  captions -> ${written} .vtt files beside the casts`);
  console.log('');
  console.log('  The commands, their output and their durations are real.');
  console.log('  The typing is a reconstruction: nobody typed these, a model called a tool.');
  console.log('');
  console.log('  Play one:   npx asciinema-player <file>   (or asciinema play)');
  console.log('  To GIF:     agg <file> out.gif');
  return { output: 'cast', dir: outDir, session: { id: playback.session.id } };
}

async function cmdSeries(project: string, flags: Flags): Promise<unknown> {
  const refs = await sessionsForProject(project);
  console.log(`${refs.length} sessions for "${project}":`);
  for (const r of refs) {
    console.log(`  ${r.modified.toISOString().slice(0, 10)}  ${human(r.bytes).padStart(8)}  ${r.title ?? '(untitled)'}`);
  }
  console.log('');

  const series = await buildSeries(
    refs.map((r) => r.file),
    {
      redactMode: flags.redact,
      images: flags.images,
      engine: flags.engine,
      share: flags.share,
      mode: flags.mode,
      termsFile: flags.terms ?? resolve('redact.json'),
    },
    (line) => process.stderr.write(`${line}\n`),
  );
  const { sources } = series;
  const playback = scoped(series.playback, flags);

  const outDir = resolve(flags.out);
  mkdirSync(outDir, { recursive: true });
  const stem = join(outDir, `series-${playback.session.projectName}`);
  const { path, report, article, picks } = await writeArticle(playback, flags, outDir, stem, sources);

  console.log('');
  reportArticle(article, playback, path, picks);
  console.log(`  merged from ${sources.length} sessions: ${sources.map((s) => s.chapters).join(' + ')} chapters`);
  return { ...articleFacts(article, playback, path, report), sources: sources.map((s) => s.id) };
}

async function cmdBuild(target: string, flags: Flags, output: Output): Promise<unknown> {
  const file = await sessionFile(target);
  const started = Date.now();
  const built = await buildPlayback({
    file,
    redactMode: flags.redact,
    images: flags.images,
    engine: flags.engine,
    share: flags.share,
    mode: flags.mode,
    termsFile: flags.terms ?? resolve('redact.json'),
  });
  const { imageBytes, imagesUnprocessed, imageLibraryError } = built;
  const playback = scoped(built.playback, flags);

  const outDir = resolve(flags.out);
  mkdirSync(outDir, { recursive: true });
  const stem = join(outDir, playback.session.id);

  if (output === 'article') {
    const { path, report, article, picks } = await writeArticle(playback, flags, outDir, stem);
    reportArticle(article, playback, path, picks);
    return articleFacts(article, playback, path, report);
  }

  if (output === 'dump') {
    const path = `${stem}.json`;
    writeFileSync(path, JSON.stringify(playback, null, 2));
    console.log(`Wrote ${path} (${human(Buffer.byteLength(JSON.stringify(playback)))})`);
    return { output: 'dump', path, session: { id: playback.session.id } };
  }

  if (flags.engine !== 'heuristic') {
    const engine = await engineFor(flags.engine, {
      model: flags.model,
      cacheDir: join(outDir, '.cache'),
      mode: flags.mode,
      log: (line) => process.stderr.write(`${line}\n`),
    });
    process.stderr.write(`Writing briefings for ${playback.chapters.length} chapters…\n`);
    try {
      const written = await engine.enrichBriefings?.(
        playback.chapters,
        playback.chapters.map((c) => chapterDigest(c, profileFor(flags.mode).digest)),
      );
      let n = 0;
      for (const c of playback.chapters) {
        const got = written?.get(c.index);
        if (!got) continue;
        c.briefing = { ...c.briefing, did: got.did, why: got.why };
        n++;
      }
      if (n) console.log(`  ${n} of ${playback.chapters.length} briefings written by ${flags.engine}`);
    } catch (err) {
      process.stderr.write(`briefings failed, keeping heuristic text: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  const html = renderPage(playback);
  const htmlPath = `${stem}.html`;
  writeFileSync(htmlPath, html);

  const reportPath = writeRedactionReport(stem, playback);

  const t = playback.synopsis.totals;
  console.log(`${playback.session.title}`);
  console.log(
    `  ${t.chapters} chapters · ${t.beats} beats · ${t.commands} commands${t.lookups ? ` · ${t.lookups} lookups` : ''} · ${t.edits} edits · ${t.screenshots} screenshots · ${t.questions} questions · ${t.errors} errors`,
  );
  console.log(
    `  ${duration(playback.session.wallClockMs)} wall clock, ${duration(playback.session.activeMs)} active · ${playback.session.models.join(', ') || 'unknown model'}`,
  );
  console.log(
    `  redaction ${playback.redactionMode}: ${playback.redactions.reduce((n, r) => n + r.count, 0)} replacements across ${playback.redactions.length} rules`,
  );
  console.log(
    `  images ${flags.images === 'keep' ? human(imageBytes) : 'dropped'} · parsed ${playback.stats.parsed}/${playback.stats.lines} lines, ${playback.stats.offPathRecords} off-path records skipped`,
  );
  console.log(`  -> ${htmlPath} (${human(Buffer.byteLength(html))}) in ${duration(Date.now() - started)}`);
  console.log(`  -> ${reportPath}`);
  warnImages(imagesUnprocessed, imageLibraryError);
  warnIfLive(playback.session);
  return {
    output: 'playback',
    path: htmlPath,
    redactionReport: reportPath,
    mode: flags.mode ?? 'overview',
    title: playback.session.title,
    chapters: t.chapters,
    steps: t.beats,
    redactions: playback.redactions.reduce((n, r) => n + r.count, 0),
    session: { id: playback.session.id, stillOpen: Boolean(playback.session.stillOpen) },
  };
}

/**
 * Say when screenshots were kept at full size. The page is several times
 * larger than it should be in that case, and the reason is invisible from
 * the outside: this used to fail without a word.
 */
function warnImages(unprocessed: number, libraryError?: string): void {
  if (!unprocessed) return;
  if (libraryError) {
    console.log(`  note: ${plural(unprocessed, 'screenshot')} kept at full size — the image library did not load (${libraryError.split('\n')[0]})`);
  } else {
    console.log(`  note: ${plural(unprocessed, 'screenshot')} kept at full size — ${unprocessed === 1 ? 'it' : 'they'} could not be decoded`);
  }
}

const SNIPPET_MARK = '## Session playback notes';

/**
 * Show, and optionally install, the guidance that makes future sessions
 * easier to replay. Installing edits a machine-wide file that affects every
 * project, so it never happens without --install being asked for explicitly.
 */
function cmdInit(install: boolean): unknown {
  const here = dirname(fileURLToPath(import.meta.url));
  const snippetPath = join(here, '..', '..', 'claude-md-snippet.md');
  const snippet = readFileSync(snippetPath, 'utf8').trimEnd();
  const target = join(homedir(), '.claude', 'CLAUDE.md');

  if (!install) {
    console.log(snippet);
    console.log('');
    console.log(`This is guidance for Claude Code itself, not for makingof.`);
    console.log(`Adding it to ${target} makes every future session on this`);
    console.log('machine explain itself better, which is what this tool reads.');
    console.log('');
    console.log('  makingof init --install     append it to that file');
    console.log('');
    console.log('It changes how Claude writes in every project here. Read it first.');
    return { installed: false, target, snippet };
  }

  if (existsSync(target) && readFileSync(target, 'utf8').includes(SNIPPET_MARK)) {
    console.log(`Already present in ${target}. Nothing to do.`);
    return { installed: true, alreadyPresent: true, target };
  }
  mkdirSync(dirname(target), { recursive: true });
  const prefix = existsSync(target) ? '\n\n' : '';
  appendFileSync(target, `${prefix}${snippet}\n`);
  console.log(`Added the playback notes to ${target}.`);
  console.log('New sessions started from now on will pick it up.');
  return { installed: true, alreadyPresent: false, target };
}

function usageText(): string {
  return `makingof - every AI project deserves a making-of

  makingof                                      open the library in your browser
  makingof serve [--port <n>] [--no-open]       the same, said explicitly
                    [--no-prose]                   do not write the prose when a page is opened
  makingof list
  makingof article <file|session-id> [options]   the short read
  makingof build   <file|session-id> [options]   the full playback
  makingof dump    <file|session-id> [options]
  makingof series  <project-name> [options]      every session as one story
  makingof cast    <file|session-id>             asciicast files per chapter
  makingof path    <file|session-id>             print the transcript's path
  makingof init [--install]                     guidance for future sessions
  makingof doctor                               what is installed, what is missing, and how to fix it
  makingof agent-guide                          how an AI agent should drive makingof (paste this to yours)
  makingof --version                            the version, for a bug report
  makingof init --project --level stills|clips|off
                                                this project's agents keep a record from now on
  makingof note --what "..." [--why "..."] [--version N] [--decision|--fix] [--media <file>]
                                                one line in that record
  makingof keep <session> | --project | --all   archive sessions past Claude Code's 30-day cleanup

  A making-of, in a post folder:
  makingof story <session> [--out <dir>] [--from …] [--to …] [--media <dir>]…
                                                the material: digest.json, corpus.txt, guide.md, media/
  makingof write  <dir>                         write draft.md through your Claude Code login
                                                (or let your agent write it from guide.md)
  makingof verify <dir> [--against-accepted]    quotes, numbers and pictures against the record
  makingof render <dir> [--format md] [--site-url <url>]   site/: index.html, post.md, media/
                 [--ssg astro|hugo|jekyll|eleventy|mkdocs|docusaurus] [--site-root <site>] [--slug s]
                                                also as a draft in a site generator's layout
  makingof media  <dir> --add m45,m46           prepare more of the media the digest found
  makingof accept <dir>                         keep this version; later updates leave it alone
  makingof badge  <dir> --site-url <url>        a making-of badge for the project's README
  makingof update <dir>                         what happened since: new turns, stale facts
  makingof diff   <dir>                         what changed since the accepted version

A <session-id> is any unambiguous prefix of the id that list shows.

Options
  --out <dir>        output directory (default: out)
  --redact <mode>    off | standard | strict (default: standard)
  --images <mode>    keep | drop (default: keep)
  --engine <name>    heuristic | claude-code (default: heuristic)
  --model <name>     model for the claude-code engine (default: sonnet)
  --terms <file>     extra literal terms to redact (default: ./redact.json)
  --share            force redaction and drop screenshots
  --mode <mode>      who the page is for: ${MODE_IDS.join(' | ')} (default: overview)
                     overview: the short read for someone who has never programmed
                     learn: each move named as a technique, and why it followed the last
                     deep: for engineers; decisions as records, commands and changes shown open
  --for <who>        older name: reader = --mode overview, student = --mode learn
  --from <n|date>    tell only part of the session, from a chapter number or a date (2026-11-09)
  --to <n|date>      ... up to a chapter number or a date; the page says what was left out
  --format <f>       article: html (default, interactive) | md (article.md + media/) |
                     folder (md, a page with no script, and the data)
  --flat             list: one table instead of grouping by project
  --json             one JSON document on stdout: {ok, data} or {ok, error:{code, message, next}};
                     what a person reads goes to stderr. Exit 0 ok, 1 failed, 2 usage.
`;
}

function usage(): void {
  console.log(usageText());
}

/** The library: every session, in the browser, built when opened. */
async function cmdServe(flags: Flags): Promise<unknown> {
  const library = new Library({ termsFile: flags.terms, log: (line) => process.stderr.write(`${line}\n`) });
  // Run twice and the second one just opens the first. Whatever port was
  // asked for is the one to check; port 0 means "any free one" and is never
  // already ours.
  const want = flags.port ?? DEFAULT_PORT;
  if (want !== 0) {
    const running = await alreadyRunning(want);
    if (running) {
      console.log(`Already running at ${running}`);
      if (!flags.noOpen && !jsonMode) openBrowser(running);
      return { url: running, alreadyRunning: true };
    }
  }
  const server = await serve({ port: flags.port, open: !flags.noOpen && !jsonMode, library, autoWrite: !flags.noProse });
  console.log(`Library at ${server.url}  (Ctrl-C to stop)`);
  // It keeps running, so an agent gets its document now rather than never.
  if (jsonMode) emit({ ok: true, data: { url: server.url, home: library.home, alreadyRunning: false } });
  console.log(`Pages and copies of what you open are kept under ${library.home}`);
  const stop = () => {
    void server.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  await new Promise(() => {});
}

/** Ask the project's agents to keep a record from now on (record.ts). */
async function cmdInitProject(flags: Flags): Promise<unknown> {
  if (flags.level === 'never') {
    // Read by the plugin's session-start hook: never ask about a record again, anywhere.
    mkdirSync(libraryHome(), { recursive: true });
    writeFileSync(join(libraryHome(), 'never-ask'), `${new Date().toISOString()}\n`);
    console.log('makingof will not ask about keeping a record again. Run init --project --level stills in a project to start one anyway.');
    return { neverAsk: true };
  }
  const root = projectRoot();
  let level = flags.level as RecordLevel | undefined;
  if (!level) {
    if (!process.stdin.isTTY || jsonMode) throw usageError('Say how much to keep: --level stills | clips | off');
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    const a = (await rl.question('Keep a making-of record in this project? [s]tills, still and [c]lips, or [o]ff: ')).trim().toLowerCase();
    rl.close();
    level = a.startsWith('c') ? 'clips' : a.startsWith('o') || a.startsWith('n') ? 'off' : 'stills';
  }
  const r = initProject(root, level);
  // Turning it on early also rescues every session the project already has.
  const kept = level === 'off' ? undefined : keepSessions(sessionsOfProject(await listAllSessions(), root), archiveRoot());
  if (level === 'off') console.log(`No record will be kept in ${root}. Run this again with --level stills to start one.`);
  else {
    console.log(`Keeping a making-of record in ${root} (${level}).`);
    for (const f of r.wrote) console.log(`  added the instructions to ${f}`);
    for (const f of r.alreadyPresent) console.log(`  ${f} already had them`);
    for (const f of r.created) console.log(`  created ${f}`);
    if (kept) console.log(`  archived ${plural(kept.kept.length + kept.unchanged.length, 'existing session')} of this project, so Claude Code's cleanup cannot take them`);
    console.log('Agents pick this up in their next session. Stills and clips stay out of git; the notes are kept.');
  }
  return { ...r, kept };
}

/** One line in the project's record (record.ts). */
function cmdNote(flags: Flags): unknown {
  const n = flags.note;
  if (!n.what) throw usageError('Usage: makingof note --what "<what changed>" [--why "<why>"] [--version N] [--decision|--fix] [--media <file>]');
  const root = projectRoot();
  let entry: NoteEntry;
  try {
    entry = addNote(root, { kind: n.kind ?? (n.version ? 'iteration' : 'note'), what: n.what, why: n.why, version: n.version, media: flags.media.length ? flags.media : undefined });
  } catch (err) {
    throw new CliError(err instanceof Error ? err.message : String(err), 'not-found');
  }
  console.log(`Noted in ${root}/makingof: ${entry.what}`);
  return { root, entry };
}

/** Copy sessions into the archive so they outlive Claude Code's cleanup (keep.ts). */
async function cmdKeep(positionals: string[], rest: string[]): Promise<unknown> {
  const all = await listAllSessions();
  let refs;
  let what: string;
  if (rest.includes('--all')) {
    refs = all;
    what = 'every session';
  } else if (rest.includes('--project')) {
    const root = projectRoot();
    if (rest.includes('--stop')) {
      setProjectKeep(root, false);
      console.log(`${root}: new sessions will no longer be kept. Copies already in ${archiveRoot()} stay until you delete them.`);
      return { root, keep: false };
    }
    setProjectKeep(root, true);
    refs = sessionsOfProject(all, root);
    what = `the sessions of ${root}`;
  } else if (positionals[0]) {
    const file = await sessionFile(positionals[0]);
    refs = all.filter((s) => s.file === file);
    what = `session ${positionals[0]}`;
  } else {
    throw usageError('Usage: makingof keep <session> | --project [--stop] | --all');
  }
  const r = keepSessions(refs, archiveRoot());
  const retention = claudeRetentionDays();
  console.log(`Kept ${what} in ${archiveRoot()}: ${plural(r.kept.length, 'copied')}${r.unchanged.length ? `, ${r.unchanged.length} already current` : ''}${r.failed.length ? `, ${r.failed.length} failed` : ''}.`.replace('copieds', 'copied'));
  for (const f of r.failed) console.log(`  ${f.id}: ${f.error}`);
  console.log(`Claude Code deletes a transcript after ${retention.days} days without activity${retention.set ? ' (cleanupPeriodDays in ~/.claude/settings.json)' : ' by default'}; these copies stay until you delete them.`);
  if (rest.includes('--project')) console.log(`New sessions in this project are kept as they end, through the makingof plugin's end-of-session hook (makingof must be on PATH). Stop with: makingof keep --project --stop`);
  if (r.failed.length) process.exitCode = 1;
  return { archive: archiveRoot(), ...r, retentionDays: retention.days, ...(rest.includes('--project') ? { keep: true } : {}) };
}

/** A redactor for text that reaches a post outside the playback: file names, notes. */
function redactorFor(flags: Flags, projectPath?: string): (s: string) => string {
  const r = new Redactor({ mode: flags.redact, terms: loadTerms(flags.terms ?? resolve('redact.json')), projectPath });
  return (s) => r.text(s);
}

/** The project's own record and media, when it keeps one (record.ts). */
function projectRecord(projectPath: string | undefined, flags: Flags) {
  const dirs = [...flags.media];
  if (projectPath && existsSync(join(projectPath, 'makingof')) && !dirs.some((d) => resolve(d) === join(projectPath, 'makingof'))) dirs.push(join(projectPath, 'makingof'));
  return { dirs, notes: projectPath ? readNotes(projectPath) : [] };
}

/** Start a post: the folder a writer works in (post.ts). */
async function cmdStory(target: string, flags: Flags): Promise<unknown> {
  const file = await sessionFile(target);
  const built = await buildPlayback({ file, redactMode: flags.redact, images: 'drop', engine: 'heuristic', share: flags.share, termsFile: flags.terms ?? resolve('redact.json') });
  const playback = scoped(built.playback, flags);
  const dir = resolve(flags.out === 'out' ? join('out', `story-${playback.session.id.slice(0, 8)}`) : flags.out);
  const project = playback.session.project;
  const rec = projectRecord(project, flags);
  const digest = await createPost({
    dir,
    playback,
    scope: { from: flags.from, to: flags.to },
    mediaDirs: rec.dirs,
    notes: rec.notes,
    notesRoot: project,
    redact: redactorFor(flags, project),
    clipSeconds: flags.clip,
    voicePrompt: flags.voicePrompt,
  });
  const f = digest.facts;
  console.log(`${digest.session.title}`);
  console.log(`  ${plural(f.prompts, 'message')} from the author, ${f.corrections} pushing back, ${f.admissions} with the model admitting a mistake · ${plural(f.days, 'day')} · ${f.models.join(', ')}`);
  console.log(`  ${plural(digest.turningPoints.length, 'turning point')}:`);
  for (const t of digest.turningPoints) console.log(`    ${t.id.padEnd(4)} ${t.at.slice(0, 10)}  ${t.prompt.replace(/\s+/g, ' ').slice(0, 76)}`);
  if (rec.dirs.length) console.log(`  media: ${digest.media.length} prepared, ${digest.mediaAvailable.length} more found${rec.notes.length ? `, ${plural(rec.notes.length, 'note')} from the project's record` : ''}`);
  console.log(`  -> ${dir}`);
  console.log('');
  console.log('Next: have your agent write draft.md there by following guide.md, or run');
  console.log(`  makingof write ${dir}`);
  console.log(`then: makingof verify ${dir}   and   makingof render ${dir}`);
  warnIfLive(playback.session);
  return { dir, facts: f, turningPoints: digest.turningPoints.map((t) => ({ id: t.id, at: t.at, kinds: t.kinds })), media: digest.media.length, mediaAvailable: digest.mediaAvailable.length, next: [`write draft.md following ${join(dir, 'guide.md')}`, `makingof verify ${dir}`, `makingof render ${dir}`] };
}

function printReport(r: VerifyReport): void {
  for (const e of r.errors) console.log(`  ✗ ${e.check}${e.line ? ` (line ${e.line})` : ''}: ${e.message}${e.fix ? `\n      ${e.fix}` : ''}`);
  for (const w of r.warnings) console.log(`  ! ${w.check}${w.line ? ` (line ${w.line})` : ''}: ${w.message}`);
  console.log(`  ${r.ok ? 'passes' : `${plural(r.errors.length, 'problem')} to fix`} · ${r.stats.words} words · ${r.stats.quotes} quotes · ${r.stats.media} pictures · ${r.stats.tellsPer1000} tells per 1,000 words`);
}

async function cmdPost(command: string, dir: string, flags: Flags): Promise<unknown> {
  if (command === 'verify') {
    const r = verifyPost(dir, { againstAccepted: flags.againstAccepted, revise: flags.revise });
    printReport(r);
    if (!r.ok) process.exitCode = 1;
    return r;
  }
  if (command === 'write') {
    const engine = (await engineFor('claude-code', { model: flags.model, cacheDir: join(resolve(dir), '.cache'), log: (l) => process.stderr.write(`${l}\n`) })) as ClaudeCodeEngine;
    const r = await writeStory(dir, engine, (l) => process.stderr.write(`${l}\n`));
    console.log(`Wrote ${join(resolve(dir), 'draft.md')} in ${plural(r.rounds, 'round')}; voice check: ${r.edits.applied} edits applied, ${r.edits.rejected.length} rejected.`);
    for (const m of r.mustFix) console.log(`  must fix: ${m}`);
    printReport(r.report);
    if (!r.report.ok) process.exitCode = 1;
    return r;
  }
  if (command === 'render') {
    let r;
    try {
      r = await renderPost(dir, { format: flags.format, siteUrl: flags.siteUrl, disclosure: flags.disclosure, prompts: flags.prompts, credit: flags.credit, ssg: flags.ssg, siteRoot: flags.siteRoot, slug: flags.slug, force: flags.force });
    } catch (err) {
      throw new CliError(err instanceof Error ? err.message : String(err), 'not-verified', `makingof verify ${dir}`);
    }
    for (const w of r.warnings) console.log(`  ! ${w}`);
    console.log(`  -> ${r.dir} (${plural(r.files.length, 'file')})`);
    if (r.ssg) {
      console.log(`  -> ${join(r.ssg.root, r.ssg.post)} (${flags.ssg}, as a draft; ${plural(r.ssg.files.length - 1, 'picture')})`);
      for (const n of r.ssg.notes) console.log(`     ${n}`);
    }
    return r;
  }
  if (command === 'media') {
    const ids = flags.add.flatMap((a) => a.split(',')).map((s) => s.trim()).filter(Boolean);
    if (!ids.length) throw usageError(`Usage: makingof media ${dir} --add m45,m46   (ids from digest.json → mediaAvailable)`);
    const added = await addMedia(dir, ids, flags.clip);
    for (const m of added) console.log(`  ${m.id}  ${m.path}${m.trimmed ? `  (${trimLabel(m.trimmed)})` : ''}`);
    console.log(`Prepared ${plural(added.length, 'file')}; use them as ![caption](path) in draft.md.`);
    return { added };
  }
  if (command === 'badge') {
    if (!flags.siteUrl) throw usageError(`Usage: makingof badge ${dir} --site-url <where the post is published>`);
    const md = `[![making-of](https://img.shields.io/badge/making--of-read_the_story-1d3f8a)](${flags.siteUrl})`;
    console.log('For the project\'s README, so visitors can find how it was made:\n');
    console.log(md);
    return { markdown: md };
  }
  if (command === 'accept') {
    let r;
    try {
      r = acceptPost(dir);
    } catch (err) {
      throw new CliError(err instanceof Error ? err.message : String(err), 'not-verified', `makingof verify ${dir}`);
    }
    console.log(`Accepted version ${r.version}; a copy is at ${r.path}. Updates will leave its sections as they are.`);
    return r;
  }
  if (command === 'diff') {
    const d = diffPost(dir);
    for (const s of d) {
      if (s.state === 'same') continue;
      console.log(`\n${s.state.toUpperCase()}  ${s.heading || 'the opening'}`);
      for (const l of s.lines ?? []) console.log(`  ${l}`);
    }
    const n = d.filter((s) => s.state !== 'same').length;
    console.log(n ? `\n${plural(n, 'section')} ${n === 1 ? 'differs' : 'differ'} from the accepted version.` : 'Nothing differs from the accepted version.');
    return { sections: d };
  }
  if (command === 'update') {
    const digest = readDigest(dir);
    const file = await sessionFile(digest.session.id);
    const { playback } = await buildPlayback({ file, redactMode: flags.redact, images: 'drop', engine: 'heuristic', termsFile: flags.terms ?? resolve('redact.json') });
    const rec = projectRecord(playback.session.project, flags);
    const u = await updatePost(dir, playback, { mediaDirs: rec.dirs, notes: rec.notes, notesRoot: playback.session.project, redact: redactorFor(flags, playback.session.project), clipSeconds: flags.clip });
    if (u.nothingNew) console.log('Nothing new since the accepted version: no new turns, and every fact is the same.');
    else {
      console.log(`Since version ${u.sinceVersion}: ${plural(u.turns.length, 'new message')}, ${plural(u.turningPoints.length, 'new turning point')}, ${plural(u.media.length, 'new picture')}.`);
      for (const s of u.staleFacts) console.log(`  stale: ${s.key} was ${s.old}, now ${s.now}`);
      console.log(`Written to ${join(resolve(dir), 'update.json')}. Add new sections for the new turning points and fix the stale facts, leaving accepted sections as they are; then`);
      console.log(`  makingof verify ${dir} --against-accepted   and   makingof diff ${dir}`);
    }
    return u;
  }
  throw usageError(`Unknown command ${command}`);
}

/** What is installed, what is missing, and what each missing piece costs. */
async function cmdDoctor(): Promise<unknown> {
  type Check = { name: string; ok: boolean; required: boolean; detail: string; fix?: string };
  const checks: Check[] = [];

  const node = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'node', ok: node >= 22, required: true, detail: `Node ${process.versions.node}`,
    fix: node >= 22 ? undefined : 'Install Node 22 or newer.',
  });

  const root = projectsRoot();
  const sessions = existsSync(root) ? (await listSessions()).length : 0;
  checks.push({
    name: 'sessions', ok: sessions > 0, required: true,
    detail: existsSync(root) ? `${plural(sessions, 'Claude Code session')} under ${root}` : `${root} does not exist`,
    fix: sessions > 0 ? undefined : 'Use Claude Code at least once; makingof reads the sessions it records.',
  });

  const claude = await claudeCliVersion();
  checks.push({
    name: 'claude', ok: Boolean(claude), required: false,
    detail: claude ? `claude ${claude}: prose can be written with --engine claude-code` : 'the claude command was not found: pages use the offline text',
    fix: claude ? undefined : 'Install Claude Code and log in (https://claude.com/claude-code).',
  });

  let sharp = false;
  try {
    await import('sharp');
    sharp = true;
  } catch {
    /* optional */
  }
  checks.push({
    name: 'sharp', ok: sharp, required: false,
    detail: sharp ? 'sharp loads: screenshots are shrunk before embedding' : 'sharp is not installed: screenshots are embedded full size',
    fix: sharp ? undefined : 'Reinstall makingof; sharp is optional and may not build on every platform.',
  });

  const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  const ffOk = ff.status === 0;
  checks.push({
    name: 'ffmpeg', ok: ffOk, required: false,
    detail: ffOk ? `${ff.stdout.split('\n')[0].split(' ').slice(0, 3).join(' ')}: videos can be trimmed and resized` : 'ffmpeg not found: videos are copied as they are',
    fix: ffOk ? undefined : 'Install ffmpeg (on macOS: brew install ffmpeg).',
  });

  const retention = claudeRetentionDays();
  const archived = (await listSessions(archiveRoot())).length;
  checks.push({
    name: 'keeping', ok: true, required: false,
    detail: `Claude Code keeps transcripts ${retention.days} days after their last activity${retention.set ? '' : ' (the default)'}; ${plural(archived, 'session')} archived by makingof`,
    fix: archived ? undefined : 'makingof keep --project (or --all) copies sessions so a long project can still be told later.',
  });

  const home = libraryHome();
  checks.push({
    name: 'library', ok: true, required: false,
    detail: `pages and archived transcripts are kept under ${home}${home.endsWith('.aiexplainer') ? ' (the folder from before the rename)' : ''}`,
  });

  for (const c of checks) {
    const mark = c.ok ? 'ok     ' : c.required ? 'MISSING' : 'missing';
    console.log(`  ${mark}  ${c.name.padEnd(8)}  ${c.detail}`);
    if (c.fix) console.log(`           ${''.padEnd(8)}  ${c.fix}`);
  }
  const ok = checks.every((c) => c.ok || !c.required);
  if (!ok) process.exitCode = 1;
  return { ok, checks };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  jsonMode = argv.includes('--json');
  // Everything a person reads goes to stderr, so stdout is one JSON document.
  if (jsonMode) console.log = (...args: unknown[]) => console.error(...args);
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : undefined;
  const rest = command ? argv.slice(1) : argv;
  if (rest.includes('--help') || rest.includes('-h') || command === 'help') {
    if (jsonMode) emit({ ok: true, data: { usage: usageText() } });
    else usage();
    return;
  }
  // Only on its own: `note --version 3` names a version of the author's work.
  if (argv[0] === '--version' || argv[0] === '-v' || command === 'version') {
    if (jsonMode) emit({ ok: true, data: { version: VERSION } });
    else console.log(VERSION);
    return;
  }
  const { positionals, flags } = parseFlags(rest);
  let data: unknown;

  switch (command) {
    case 'serve':
      data = await cmdServe(flags);
      break;
    case 'list':
      data = await cmdList(flags);
      break;
    case 'init':
      data = rest.includes('--project') ? await cmdInitProject(flags) : cmdInit(rest.includes('--install'));
      break;
    case 'note':
      data = cmdNote(flags);
      break;
    case 'keep':
      data = await cmdKeep(positionals, rest);
      break;
    case 'story':
    case 'digest': {
      const target = positionals[0];
      if (!target) throw usageError('Usage: makingof story <session> [--out <folder>] [--from …] [--to …] [--media <folder>]…');
      data = await cmdStory(target, flags);
      break;
    }
    case 'write':
    case 'verify':
    case 'render':
    case 'accept':
    case 'badge':
    case 'media':
    case 'update':
    case 'diff': {
      const dir = positionals[0];
      if (!dir) throw usageError(`Usage: makingof ${command} <post-folder>`);
      try {
        data = await cmdPost(command, dir, flags);
      } catch (err) {
        if (err instanceof CliError) throw err;
        throw new CliError(err instanceof Error ? err.message : String(err), 'failed');
      }
      break;
    }
    case 'doctor':
      data = await cmdDoctor();
      break;
    case 'agent-guide': {
      // From the installed version, so an agent's instructions match the tool it runs.
      const here = dirname(fileURLToPath(import.meta.url));
      const path = [join(here, '..', '..', 'prompts', 'agent-guide.md'), join(here, '..', 'prompts', 'agent-guide.md')].find((p) => existsSync(p));
      if (!path) throw new CliError('The agent guide is missing from this installation.', 'not-found', 'https://github.com/rabahs/makingof#install');
      const text = readFileSync(path, 'utf8');
      if (jsonMode) data = { guide: text, version: JSON.parse(readFileSync(join(dirname(path), '..', 'package.json'), 'utf8')).version };
      else process.stdout.write(text);
      break;
    }
    case 'cast': {
      const target = positionals[0];
      if (!target) throw usageError('Usage: makingof cast <file|session-id>');
      data = await cmdCast(target, flags);
      break;
    }
    case 'path': {
      const target = positionals[0];
      if (!target) throw usageError('Usage: makingof path <file|session-id>');
      const path = await sessionFile(target);
      // Bare, on stdout, so it composes: cat "$(makingof path a1b2c3d4)"
      if (jsonMode) data = { path };
      else console.log(path);
      break;
    }
    case 'series': {
      const project = positionals[0];
      if (!project) throw usageError('Usage: makingof series <project-name>');
      data = await cmdSeries(project, flags);
      break;
    }
    case 'build':
    case 'article':
    case 'dump': {
      const target = positionals[0];
      if (!target) throw usageError(`Usage: makingof ${command} <file|session-id>`);
      if (command !== 'article' && flags.format !== 'html') throw usageError(`--format ${flags.format} is for articles; the playback is an interactive page. Use: makingof article ${target} --format ${flags.format}`);
      data = await cmdBuild(target, flags, command === 'dump' ? 'dump' : command === 'article' ? 'article' : 'playback');
      break;
    }
    default:
      if (command) throw usageError(`Unknown command "${command}".`);
      // No command: a person at a terminal gets the library; anything else
      // (an agent, a pipe) gets the usage and never a browser it cannot see.
      if (process.stdout.isTTY && !jsonMode) {
        await cmdServe(flags);
        break;
      }
      if (jsonMode) throw usageError('No command given.');
      usage();
  }
  if (jsonMode) emit({ ok: process.exitCode ? false : true, data: data ?? null });
}

function emit(doc: unknown): void {
  process.stdout.write(`${JSON.stringify(doc)}\n`);
}

main().catch((err: unknown) => {
  const e = err instanceof CliError ? err : new CliError(err instanceof Error ? err.message : String(err), 'failed');
  if (jsonMode) emit({ ok: false, error: { code: e.code, message: e.message, ...(e.next ? { next: e.next } : {}) } });
  else console.error(`error: ${e.message}${e.next ? `\n  next: ${e.next}` : ''}`);
  process.exitCode = e.exit;
});
