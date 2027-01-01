/**
 * The project's own pictures and films, placed beside the moment they show.
 *
 * A transcript holds the screenshots the model took, which are rarely the
 * pictures worth showing. A making-of is worth reading when every iteration
 * was filmed and the films sit in the project folder. This
 * finds those files, works out when each was made, gives each to the turn it
 * belongs to, and prepares the chosen ones for a page.
 *
 * Only names, times and notes reach the writer, and names go through the
 * redactor. Nothing here describes what a picture shows: a caption is the
 * file's own name and date, or the note written when it was saved.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import type { NoteEntry } from './record.ts';
import type { Turn } from './story/spine.ts';

export type MediaKind = 'image' | 'video';

export interface MediaItem {
  id: string;
  /** Absolute path of the original. Never written to the digest. */
  source: string;
  /** The file name, redacted. */
  name: string;
  kind: MediaKind;
  at: string;
  /** Where the time came from: a note saved with it, its file name, or its modification time. */
  timeFrom: 'note' | 'name' | 'mtime';
  version?: string;
  note?: string;
  bytes: number;
  /** The turn it was made in, if it falls inside the session. */
  turn?: string;
}

const IMAGE = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const VIDEO = new Set(['.mp4', '.mov', '.webm', '.m4v']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.godot', '.cache', 'dist', 'build', 'out', '.next', '__pycache__']);

function walk(dir: string, out: string[], depth = 0): void {
  if (depth > 8) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const n of names) {
    if (n.startsWith('.') || SKIP_DIRS.has(n)) continue;
    const p = join(dir, n);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(p, out, depth + 1);
    else if (IMAGE.has(extname(n).toLowerCase()) || VIDEO.has(extname(n).toLowerCase())) out.push(p);
  }
}

/** A date written into a path: 2026-11-09, 2026_11_09 or 20261109. */
export function dateInPath(p: string): string | undefined {
  const m = /(20\d{2})[-_]?([01]\d)[-_]?([0-3]\d)(?!\d)/.exec(p);
  if (!m) return undefined;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  return Number.isNaN(Date.parse(d)) ? undefined : d;
}

/** A version written into a path: v12, v2.8, _d5_ is not one. */
export function versionInPath(p: string): string | undefined {
  return /(?:^|[\\/_\- ])v(\d+(?:\.\d+)?[a-z]?)(?=[\\/_\-. ]|$)/i.exec(p)?.[1];
}

export interface ScanOptions {
  /** Notes from the project's record, which name media and say when it was made. */
  notes?: NoteEntry[];
  /** The root the notes' media paths are relative to. */
  notesRoot?: string;
  /** Redacts a file name before it is shown to anyone. */
  redact?: (s: string) => string;
  /** Files smaller than this are icons, not pictures. */
  minBytes?: number;
}

export function scanMedia(dirs: string[], opts: ScanOptions = {}): MediaItem[] {
  const redact = opts.redact ?? ((s: string) => s);
  const byNote = new Map<string, NoteEntry>();
  for (const n of opts.notes ?? []) for (const m of n.media ?? []) byNote.set(resolve(opts.notesRoot ?? '.', m), n);

  const files: string[] = [];
  for (const d of dirs) walk(resolve(d), files);
  const seen = new Set<string>();
  const items: MediaItem[] = [];
  for (const f of files.sort()) {
    if (seen.has(f)) continue;
    seen.add(f);
    const st = statSync(f);
    if (st.size < (opts.minBytes ?? 8 * 1024)) continue;
    const kind: MediaKind = VIDEO.has(extname(f).toLowerCase()) ? 'video' : 'image';
    const note = byNote.get(f);
    let at = st.mtime.toISOString();
    let timeFrom: MediaItem['timeFrom'] = 'mtime';
    const named = dateInPath(f);
    if (note) {
      at = note.ts;
      timeFrom = 'note';
    } else if (named && Math.abs(Date.parse(`${named}T12:00:00`) - st.mtimeMs) > 36 * 3600_000) {
      // A copied or touched file has a new modification time; the date its
      // maker wrote into the name is the better witness.
      at = new Date(`${named}T12:00:00`).toISOString();
      timeFrom = 'name';
    }
    items.push({
      id: '',
      source: f,
      name: redact(basename(f)),
      kind,
      at,
      timeFrom,
      version: note?.version ?? versionInPath(f),
      note: note ? redact([note.what, note.why].filter(Boolean).join(' — ')) : undefined,
      bytes: st.size,
    });
  }
  items.sort((a, b) => a.at.localeCompare(b.at) || a.name.localeCompare(b.name));
  items.forEach((m, i) => (m.id = `m${i + 1}`));
  return items;
}

/** Give each item to the turn it was made in; items outside the session keep no turn. */
export function assignToTurns(items: MediaItem[], turns: Turn[], graceMs = 2 * 3600_000): MediaItem[] {
  if (!turns.length) return items;
  const start = Date.parse(turns[0].at);
  const end = Date.parse(turns[turns.length - 1].endedAt) + graceMs;
  return items.map((m) => {
    const t = Date.parse(m.at);
    if (t < start || t > end) return m;
    let owner = turns[0];
    for (const turn of turns) {
      if (Date.parse(turn.at) <= t) owner = turn;
      else break;
    }
    return { ...m, turn: owner.id };
  });
}

/**
 * For each turning point, the items worth preparing: films before stills,
 * then the latest made during the turn (the result, rather than a work in
 * progress). The rest stay listed, unprepared.
 */
export function chooseForTurns(items: MediaItem[], turnIds: string[], perTurn = 2): MediaItem[] {
  const out: MediaItem[] = [];
  for (const id of turnIds) {
    const own = items.filter((m) => m.turn === id);
    own.sort((a, b) => (a.kind === b.kind ? b.at.localeCompare(a.at) : a.kind === 'video' ? -1 : 1));
    // The same film saved again for sharing or at another size is one film.
    const seen = new Set<string>();
    const distinct = own.filter((m) => {
      const k = `${m.source.replace(/[^/]+$/, '')}${m.name.replace(/[_-](?:share|web|\d{3,4}p|small|hq|final)(?=\.[^.]+$)/i, '').replace(/\.[^.]+$/, '')}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    out.push(...distinct.slice(0, perTurn));
  }
  return out;
}

export interface PreparedMedia {
  id: string;
  /** Path relative to the post folder. */
  path: string;
  poster?: string;
  kind: MediaKind;
  name: string;
  at: string;
  turn?: string;
  version?: string;
  note?: string;
  /** Set when a clip was cut short: what it was and what is shown. */
  trimmed?: { seconds: number; of: number };
  /** Set when the file was copied as it is, because the tool to shrink it is missing. */
  asIs?: boolean;
}

function haveFfmpeg(): boolean {
  return spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
}

function durationOf(file: string): number | undefined {
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  const n = Number(r.stdout?.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/**
 * Copy or shrink the chosen items into <postDir>/media. Films are cut to their
 * first `clipSeconds` and resized with ffmpeg when it is installed; the cut is
 * recorded so a caption can say so. Without ffmpeg they are copied as they are.
 */
export async function prepareMedia(items: MediaItem[], postDir: string, opts: { clipSeconds?: number } = {}): Promise<PreparedMedia[]> {
  const dir = join(postDir, 'media');
  mkdirSync(dir, { recursive: true });
  const ff = haveFfmpeg();
  const clip = opts.clipSeconds ?? 20;
  let sharp: ((typeof import('sharp'))['default']) | undefined;
  try {
    sharp = (await import('sharp')).default;
  } catch {
    sharp = undefined;
  }
  const out: PreparedMedia[] = [];
  for (const m of items) {
    const stem = `${m.id}-${m.name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '-').slice(0, 48)}`;
    const base: Omit<PreparedMedia, 'path'> = { id: m.id, kind: m.kind, name: m.name, at: m.at, turn: m.turn, version: m.version, note: m.note };
    if (m.kind === 'video') {
      const target = join(dir, `${stem}.mp4`);
      if (ff) {
        const of = durationOf(m.source);
        const r = spawnSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-i', m.source, '-t', String(clip), '-an', '-vf', 'scale=960:-2,fps=30', '-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', target]);
        if (r.status === 0) {
          const poster = join(dir, `${stem}.poster.jpg`);
          spawnSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-y', '-ss', String(Math.min(1, clip / 4)), '-i', target, '-frames:v', '1', '-q:v', '4', poster]);
          out.push({
            ...base,
            path: relative(postDir, target),
            poster: existsSync(poster) ? relative(postDir, poster) : undefined,
            trimmed: of && of > clip + 0.5 ? { seconds: clip, of: Math.round(of) } : undefined,
          });
          continue;
        }
      }
      const copy = join(dir, `${stem}${extname(m.source).toLowerCase()}`);
      copyFileSync(m.source, copy);
      out.push({ ...base, path: relative(postDir, copy), asIs: true });
      continue;
    }
    const target = join(dir, `${stem}.jpg`);
    if (sharp) {
      try {
        await sharp(m.source).rotate().resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 80 }).toFile(target);
        out.push({ ...base, path: relative(postDir, target) });
        continue;
      } catch {
        /* fall through to a copy */
      }
    }
    const copy = join(dir, `${stem}${extname(m.source).toLowerCase()}`);
    copyFileSync(m.source, copy);
    out.push({ ...base, path: relative(postDir, copy), asIs: true });
  }
  return out;
}

/** "first 20 s of 1 min 31 s", for a caption that must say a clip was cut. */
export function trimLabel(t: { seconds: number; of: number }): string {
  const fmt = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}` : `${s} s`);
  return `first ${fmt(t.seconds)} of ${fmt(t.of)}`;
}
