/**
 * Find Claude Code session files on this machine.
 *
 * Sessions live in ~/.claude/projects/<slugified-project-path>/<uuid>.jsonl and
 * are deleted after ~30 days by default, so this is also the list a future
 * archive feature would work from.
 */

import { createReadStream, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { archiveRoot } from './home.ts';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';

export interface SessionRef {
  id: string;
  file: string;
  projectSlug: string;
  project: string;
  bytes: number;
  modified: Date;
  title?: string;
  /** Sub-agent transcripts stored beside the session, if any. */
  subagents: number;
  /** Only a copy in makingof's archive is left; Claude Code's own was cleaned up. */
  archived?: boolean;
}

export function projectsRoot(): string {
  return join(homedir(), '.claude', 'projects');
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/**
 * Read only the first lines of a file to pick up its title and cwd, so listing
 * hundreds of sessions stays fast even when some are 100+ MB.
 */
async function peek(
  file: string,
  maxLines = 400,
): Promise<{ title?: string; project?: string }> {
  const rl = createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let title: string | undefined;
  let project: string | undefined;
  let custom = false;
  let n = 0;
  try {
    for await (const line of rl) {
      if (++n > maxLines) break;
      if (!line.includes('Title') && !line.includes('cwd')) continue;
      try {
        const rec = JSON.parse(line) as Record<string, unknown>;
        if (typeof rec.customTitle === 'string' && rec.customTitle) {
          // A later rename wins, so keep scanning rather than stopping here.
          title = rec.customTitle;
          custom = true;
        } else if (!custom && typeof rec.aiTitle === 'string' && rec.aiTitle) {
          title = rec.aiTitle;
        }
        if (!project && typeof rec.cwd === 'string') project = rec.cwd;
      } catch {
        /* tolerate partial lines */
      }
    }
  } finally {
    rl.close();
  }
  return { title, project };
}

/**
 * Claude Code stores sub-agent transcripts under
 * <session-id>/subagents/agent-*.jsonl beside the parent session.
 */
export function countSubagents(sessionDir: string): number {
  return safeReaddir(join(sessionDir, 'subagents')).filter((f) => f.endsWith('.jsonl'))
    .length;
}

export async function listSessions(root = projectsRoot()): Promise<SessionRef[]> {
  const out: SessionRef[] = [];
  for (const slug of safeReaddir(root)) {
    const dir = join(root, slug);
    let dirStat;
    try {
      dirStat = statSync(dir);
    } catch {
      continue;
    }
    if (!dirStat.isDirectory()) continue;

    for (const name of safeReaddir(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const file = join(dir, name);
      const st = statSync(file);
      const { title, project } = await peek(file);
      out.push({
        subagents: countSubagents(join(dir, basename(name, '.jsonl'))),
        id: basename(name, '.jsonl'),
        file,
        projectSlug: slug,
        project: project ?? slug.replace(/-/g, '/'),
        bytes: st.size,
        modified: st.mtime,
        title,
      });
    }
  }
  return out.sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

/** Every session belonging to one project, oldest first. */
export async function sessionsForProject(arg: string): Promise<SessionRef[]> {
  const all = await listSessions();
  const needle = arg.toLowerCase().replace(/\/+$/, '');
  const matches = all.filter((s) => {
    const name = basename(s.project).toLowerCase();
    return name === needle || s.project.toLowerCase().endsWith(`/${needle}`) || s.projectSlug.toLowerCase().endsWith(needle);
  });
  if (matches.length === 0) {
    const names = [...new Set(all.map((s) => basename(s.project)))].sort();
    throw new Error(`No sessions for project "${arg}". Known projects: ${names.join(', ')}`);
  }
  return matches.sort((a, b) => a.modified.getTime() - b.modified.getTime());
}

/** Resolve a CLI argument that may be a path, a session id, or a prefix. */
/**
 * Every session there is: Claude Code's own folder and makingof's archive,
 * merged by id. Claude Code deletes a transcript after 30 days without
 * activity by default; a copy kept by `makingof keep` (or by opening it in
 * the library) still lists, marked as archived.
 */
export async function listAllSessions(): Promise<SessionRef[]> {
  const live = await listSessions();
  const seen = new Set(live.map((s) => s.id));
  const kept = (await listSessions(archiveRoot())).filter((s) => !seen.has(s.id)).map((s) => ({ ...s, archived: true }));
  return [...live, ...kept].sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

export async function resolveSession(arg: string): Promise<string> {
  try {
    if (statSync(arg).isFile()) return arg;
  } catch {
    /* not a path; fall through to id lookup */
  }
  const sessions = await listAllSessions();
  const exact = sessions.find((s) => s.id === arg);
  if (exact) return exact.file;
  const prefix = sessions.filter((s) => s.id.startsWith(arg));
  if (prefix.length === 1) return prefix[0].file;
  if (prefix.length > 1) {
    throw new Error(
      `"${arg}" matches ${prefix.length} sessions. Use a longer id or the full path.`,
    );
  }
  throw new Error(`No session file or id matching "${arg}".`);
}
