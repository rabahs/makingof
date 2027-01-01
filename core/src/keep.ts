/**
 * Keep sessions past Claude Code's cleanup.
 *
 * Claude Code deletes a session's transcript after 30 days without activity
 * (its `cleanupPeriodDays` setting). A project that runs for months loses its
 * early sessions, which are usually where the decisions were made, before
 * anyone writes it up. `makingof keep` copies transcripts into makingof's
 * archive, readable by you only, where `list`, the library and story mode all
 * find them after the originals are gone.
 *
 * The copy is the raw transcript, secrets and all, exactly like Claude Code's
 * own: redaction runs when a page is built, as it does for a live session.
 * That is why it lives in your home folder at 0600 and never in a project.
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, utimesSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { SessionRef } from './discover.ts';

export interface KeepResult {
  kept: string[];
  unchanged: string[];
  failed: Array<{ id: string; error: string }>;
}

/** Copy one file atomically, private, with its original modification time; false when the copy is already current. */
function copyIfChanged(src: string, target: string): boolean {
  const s = statSync(src);
  if (existsSync(target)) {
    const t = statSync(target);
    if (t.size === s.size && Math.abs(t.mtimeMs - s.mtimeMs) < 1000) return false;
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const tmp = `${target}.tmp-${process.pid}`;
  copyFileSync(src, tmp);
  chmodSync(tmp, 0o600);
  utimesSync(tmp, s.mtime, s.mtime);
  renameSync(tmp, target);
  return true;
}

/**
 * Copy a session into the archive: its transcript and the sub-agent
 * transcripts stored beside it. Returns whether anything was copied.
 */
export function keepSession(file: string, projectSlug: string, id: string, root: string): boolean {
  let changed = copyIfChanged(file, join(root, projectSlug, `${id}.jsonl`));
  const subs = join(dirname(file), basename(file, '.jsonl'), 'subagents');
  if (existsSync(subs)) {
    for (const f of readdirSync(subs)) {
      if (f.endsWith('.jsonl')) changed = copyIfChanged(join(subs, f), join(root, projectSlug, id, 'subagents', f)) || changed;
    }
  }
  return changed;
}

export function keepSessions(refs: SessionRef[], root: string): KeepResult {
  const out: KeepResult = { kept: [], unchanged: [], failed: [] };
  for (const r of refs) {
    if (r.archived) {
      out.unchanged.push(r.id);
      continue;
    }
    try {
      (keepSession(r.file, r.projectSlug, r.id, root) ? out.kept : out.unchanged).push(r.id);
    } catch (err) {
      out.failed.push({ id: r.id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}

/** Sessions that belong to a project folder (or a folder inside it). */
export function sessionsOfProject(all: SessionRef[], projectDir: string): SessionRef[] {
  const dir = projectDir.replace(/\/+$/, '');
  return all.filter((s) => s.project === dir || s.project.startsWith(`${dir}/`));
}

/** Claude Code's retention, in days, from ~/.claude/settings.json; 30 when unset. */
export function claudeRetentionDays(): { days: number; set: boolean } {
  try {
    const s = JSON.parse(readFileSync(join(homedir(), '.claude', 'settings.json'), 'utf8')) as { cleanupPeriodDays?: number };
    if (typeof s.cleanupPeriodDays === 'number') return { days: s.cleanupPeriodDays, set: true };
  } catch {
    /* no settings file */
  }
  return { days: 30, set: false };
}
