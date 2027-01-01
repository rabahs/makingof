/**
 * Record from day one.
 *
 * A making-of is only as good as what was kept while the work happened. The
 * best ones can be told because a film was saved of every iteration; most
 * projects keep nothing. `makingof init --project` asks the
 * agents working in a project (Claude Code through CLAUDE.md, Codex, Gemini and
 * others through AGENTS.md) to keep that record: a still or a short clip of
 * each iteration they show, and one line on what changed and why. `makingof
 * note` writes the line, in a fixed format the story mode reads back.
 *
 *   makingof/index.md      one row per note, for people
 *   makingof/log.jsonl     one JSON object per note, for the tool
 *   makingof/media/        stills and clips; ignored by git by default
 *   .makingof/config.json  the project's answer, so nobody is asked twice
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { tableCell } from './markdown.ts';

export type RecordLevel = 'stills' | 'clips' | 'off';

export const RECORD_START = '<!-- makingof:record start -->';
export const RECORD_END = '<!-- makingof:record end -->';

export interface NoteEntry {
  ts: string;
  kind: 'iteration' | 'decision' | 'fix' | 'note';
  what: string;
  why?: string;
  version?: string;
  media?: string[];
}

/** The instructions an agent reads at the start of every session in the project. */
export function recordBlock(level: Exclude<RecordLevel, 'off'>): string {
  const clip = level === 'clips'
    ? ' When the change moves (an animation, a flow, a game), also save a clip of at most 20 seconds as `.mp4`.'
    : '';
  return [
    RECORD_START,
    '## Making-of record',
    '',
    'This project keeps a record of how it was made, for a write-up later (makingof). While working:',
    '',
    `- Each time you show the user a new iteration (a screen, a render, a build that runs), save a still to \`makingof/media/\` named \`YYYY-MM-DD_vN_<what>.png\`.${clip} Never overwrite an earlier version.`,
    '- Then run `makingof note --version N --what "<what changed>" --why "<why it was done>"`.',
    '- When a choice is made or an approach is rejected, run `makingof note --decision --what "<the choice>" --why "<the reason, and what was rejected>"`.',
    '- When fixing something the user reported, keep a still from before the fix and one from after, and note it with `--fix`.',
    '- Before a group of steps, say in one sentence what you are trying to establish, and name an approach you rejected and why.',
    RECORD_END,
  ].join('\n');
}

/** The project a command run here belongs to: the nearest folder holding a record, a git repository, or here. */
export function projectRoot(from = process.cwd()): string {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, '.makingof', 'config.json')) || existsSync(join(dir, 'makingof', 'log.jsonl')) || existsSync(join(dir, '.git'))) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(from);
    dir = up;
  }
}

export interface ProjectConfig {
  /** Absent when the project chose to keep its sessions but has not answered about a record. */
  record?: RecordLevel;
  decidedAt?: string;
  /** Copy this project's sessions into makingof's archive as they happen. */
  keep?: boolean;
  keepDecidedAt?: string;
}

export function readProjectConfig(root: string): ProjectConfig | undefined {
  const p = join(root, '.makingof', 'config.json');
  if (!existsSync(p)) return undefined;
  try {
    return JSON.parse(readFileSync(p, 'utf8')) as ProjectConfig;
  } catch {
    return undefined;
  }
}

/**
 * Remember whether this project's sessions are kept from now on. The plugin's
 * end-of-session hook reads it; nothing else in the config changes, so a
 * project that keeps its sessions is still asked about a record.
 */
export function setProjectKeep(root: string, keep: boolean, now = new Date()): ProjectConfig {
  const config: ProjectConfig = { ...readProjectConfig(root), keep, keepDecidedAt: now.toISOString() };
  mkdirSync(join(root, '.makingof'), { recursive: true });
  writeFileSync(join(root, '.makingof', 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  return config;
}

export interface InitProjectResult {
  root: string;
  level: RecordLevel;
  /** Instruction files the block was written into. */
  wrote: string[];
  /** Instruction files that already had it. */
  alreadyPresent: string[];
  created: string[];
}

/**
 * Record the project's answer and, unless it is `off`, write the block into
 * the instruction files the project's agents read. Never writes the block
 * twice. Creates AGENTS.md (and a CLAUDE.md that imports it) only when the
 * project has neither.
 */
export function initProject(root: string, level: RecordLevel, now = new Date()): InitProjectResult {
  const out: InitProjectResult = { root, level, wrote: [], alreadyPresent: [], created: [] };
  mkdirSync(join(root, '.makingof'), { recursive: true });
  // A record implies keeping the sessions it comes from; `off` leaves an
  // earlier `makingof keep --project` choice as it was.
  const keep = level !== 'off' || readProjectConfig(root)?.keep === true;
  writeFileSync(join(root, '.makingof', 'config.json'), `${JSON.stringify({ ...readProjectConfig(root), record: level, decidedAt: now.toISOString(), keep }, null, 2)}\n`);
  if (level === 'off') return out;

  const dir = join(root, 'makingof');
  mkdirSync(join(dir, 'media'), { recursive: true });
  if (!existsSync(join(dir, 'index.md'))) {
    writeFileSync(join(dir, 'index.md'), '# Making-of record\n\n| When | Kind | Version | What | Why | Media |\n|---|---|---|---|---|---|\n');
    out.created.push('makingof/index.md');
  }
  if (!existsSync(join(dir, 'log.jsonl'))) {
    writeFileSync(join(dir, 'log.jsonl'), '');
    out.created.push('makingof/log.jsonl');
  }
  // Stills and clips can be large and may show things not meant for a public
  // repository; the notes are small and are the record, so they are kept.
  const gi = join(root, '.gitignore');
  const line = 'makingof/media/';
  const current = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (!current.split('\n').includes(line)) {
    appendFileSync(gi, `${current && !current.endsWith('\n') ? '\n' : ''}# makingof: stills and clips stay out of git; the notes are kept\n${line}\n`);
    out.created.push('.gitignore entry');
  }

  const block = recordBlock(level);
  const files = ['CLAUDE.md', 'AGENTS.md'].map((f) => join(root, f));
  const present = files.filter((f) => existsSync(f));
  if (present.length === 0) {
    writeFileSync(join(root, 'AGENTS.md'), `${block}\n`);
    writeFileSync(join(root, 'CLAUDE.md'), '@AGENTS.md\n');
    out.created.push('AGENTS.md', 'CLAUDE.md');
    out.wrote.push('AGENTS.md');
    return out;
  }
  for (const f of present) {
    const text = readFileSync(f, 'utf8');
    const name = relative(root, f);
    if (text.includes(RECORD_START)) {
      out.alreadyPresent.push(name);
      continue;
    }
    // A CLAUDE.md that only imports AGENTS.md gets the block through it.
    if (name === 'CLAUDE.md' && /^\s*@AGENTS\.md\s*$/m.test(text) && present.some((p) => p.endsWith('AGENTS.md'))) continue;
    appendFileSync(f, `${text.endsWith('\n') ? '\n' : '\n\n'}${block}\n`);
    out.wrote.push(name);
  }
  return out;
}

/** Append one note to the record, creating it if needed. */
export function addNote(root: string, entry: Omit<NoteEntry, 'ts'>, now = new Date()): NoteEntry {
  if (!entry.what?.trim()) throw new Error('A note needs --what.');
  const full: NoteEntry = { ts: now.toISOString(), ...entry, what: entry.what.trim(), why: entry.why?.trim() || undefined };
  const dir = join(root, 'makingof');
  mkdirSync(join(dir, 'media'), { recursive: true });
  for (const m of full.media ?? []) {
    if (!existsSync(resolve(root, m))) throw new Error(`No file at ${m}. Save the still or clip first, then note it.`);
  }
  appendFileSync(join(dir, 'log.jsonl'), `${JSON.stringify(full)}\n`);
  const idx = join(dir, 'index.md');
  if (!existsSync(idx)) writeFileSync(idx, '# Making-of record\n\n| When | Kind | Version | What | Why | Media |\n|---|---|---|---|---|---|\n');
  const cell = (s?: string) => tableCell(s ?? '');
  const media = (full.media ?? []).map((m) => `[${cell(m.split('/').pop())}](${relative(dir, resolve(root, m))})`).join(' ');
  appendFileSync(idx, `| ${full.ts.slice(0, 16).replace('T', ' ')} | ${full.kind} | ${cell(full.version)} | ${cell(full.what)} | ${cell(full.why)} | ${media} |\n`);
  return full;
}

/** Every note in a project's record, oldest first; malformed lines are skipped. */
export function readNotes(root: string): NoteEntry[] {
  const p = join(root, 'makingof', 'log.jsonl');
  if (!existsSync(p) || !statSync(p).isFile()) return [];
  const out: NoteEntry[] = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as NoteEntry;
      if (e.ts && e.what) out.push(e);
    } catch {
      /* skip */
    }
  }
  return out;
}
