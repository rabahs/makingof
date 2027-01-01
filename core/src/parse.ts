/**
 * Streaming parser for Claude Code JSONL transcripts.
 *
 * Session files reach 100+ MB, so lines are read one at a time and never
 * buffered whole. Unknown record types and unparseable lines are counted and
 * skipped: the format is undocumented and version-dependent, so tolerance is
 * the point.
 */

import { createReadStream, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { countSubagents } from './discover.ts';
import type { ParseStats, SessionMeta, SessionTokens } from './model.ts';
import type { RawBlock, RawRecord, RawToolUseResult } from './types.ts';

/** Gaps longer than this are treated as the user being away, not working. */
const IDLE_GAP_MS = 5 * 60 * 1000;

export interface ToolResultRef {
  record: RawRecord;
  block: RawBlock;
  result?: RawToolUseResult;
}

export interface ParsedSession {
  /** Conversation records on the main path, in file order. */
  records: RawRecord[];
  /** tool_use_id -> the tool_result that answered it. */
  toolResults: Map<string, ToolResultRef>;
  meta: SessionMeta;
  stats: ParseStats;
}

const CONVERSATION_TYPES = new Set(['user', 'assistant', 'system']);

/** Read a JSONL transcript into raw records, skipping anything malformed. */
async function readRecords(
  file: string,
): Promise<{ records: RawRecord[]; stats: ParseStats }> {
  const records: RawRecord[] = [];
  const stats: ParseStats = {
    lines: 0,
    parsed: 0,
    unparseable: 0,
    skippedTypes: {},
    mainPathRecords: 0,
    offPathRecords: 0,
  };

  const rl = createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    stats.lines++;
    let rec: RawRecord;
    try {
      rec = JSON.parse(line) as RawRecord;
    } catch {
      stats.unparseable++;
      continue;
    }
    stats.parsed++;
    records.push(rec);
  }

  return { records: dedupe(records, stats), stats };
}

/**
 * A session that is resumed after a compaction can have its earlier history
 * written into the file a second time, byte for byte, same uuids. Left alone
 * that replays the first hour of a session twice. Keep the first copy.
 */
function dedupe(records: RawRecord[], stats: ParseStats): RawRecord[] {
  const seen = new Set<string>();
  const out: RawRecord[] = [];
  let dropped = 0;
  for (const r of records) {
    if (r.uuid) {
      if (seen.has(r.uuid)) {
        dropped++;
        continue;
      }
      seen.add(r.uuid);
    }
    out.push(r);
  }
  if (dropped) stats.duplicateRecords = dropped;
  return out;
}

/**
 * How fresh the session is.
 *
 * Two hours is a judgement call, not a fact: sessions pause for lunch and
 * resume. It is short enough to catch one still under way and long enough not
 * to flag yesterday's work, and the exact age is reported alongside so a
 * reader can decide for themselves.
 */
const STILL_OPEN_MINUTES = 120;

function liveness(
  endedAt: string,
  sourceRecords: number,
): { ageMinutes?: number; stillOpen?: boolean; sourceRecords: number } {
  const last = Date.parse(endedAt);
  if (Number.isNaN(last)) return { sourceRecords };
  const ageMinutes = Math.max(0, Math.round((Date.now() - last) / 60000));
  return {
    ageMinutes,
    stillOpen: ageMinutes < STILL_OPEN_MINUTES ? true : undefined,
    sourceRecords,
  };
}

/**
 * Walk parentUuid links back from the newest leaf to find the surviving
 * conversation, so abandoned branches (rewinds, edited prompts) drop out.
 * compact_boundary records break the parent chain, so logicalParentUuid is
 * followed as a fallback.
 */
function mainPathUuids(records: RawRecord[]): Set<string> {
  const byUuid = new Map<string, RawRecord>();
  for (const r of records) if (r.uuid) byUuid.set(r.uuid, r);

  // Newest leaf: the last conversation record in the file.
  let leaf: string | undefined;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.uuid && CONVERSATION_TYPES.has(r.type ?? '') && !r.isSidechain) {
      leaf = r.uuid;
      break;
    }
  }

  const chain = new Set<string>();
  let cursor: string | null | undefined = leaf;
  while (cursor && !chain.has(cursor)) {
    chain.add(cursor);
    const r = byUuid.get(cursor);
    if (!r) break;
    cursor = r.parentUuid ?? r.logicalParentUuid ?? null;
  }
  return chain;
}

/** Normalise a tool_result block's payload into a preview string. */
export function blockText(block: RawBlock): string {
  if (typeof block.content === 'string') return block.content;
  if (Array.isArray(block.content)) {
    return block.content
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n');
  }
  return '';
}

function collectSessionFacts(
  records: RawRecord[],
  file: string,
): { title: string; project: string; entrypoint?: string } {
  let title = '';
  for (const r of records) {
    if (r.type === 'custom-title' && r.customTitle) title = r.customTitle;
    else if (r.type === 'ai-title' && r.aiTitle && !title) title = r.aiTitle;
  }
  // custom-title wins over ai-title, but a later ai-title beats an empty title.
  if (!title) {
    for (let i = records.length - 1; i >= 0 && !title; i--) {
      if (records[i].aiTitle) title = records[i].aiTitle as string;
    }
  }

  let project = '';
  let entrypoint: string | undefined;
  for (const r of records) {
    if (!project && r.cwd) project = r.cwd;
    if (!entrypoint && r.entrypoint) entrypoint = r.entrypoint;
    if (project && entrypoint) break;
  }
  if (!project) project = decodeProjectSlug(file);

  return { title: title || basename(file, '.jsonl'), project, entrypoint };
}

/**
 * Claude Code names project directories by replacing path separators with
 * dashes, which is lossy (a real dash in a folder name is indistinguishable).
 * Only used when no record carries a cwd.
 */
export function decodeProjectSlug(file: string): string {
  const dir = basename(file.replace(/\/[^/]+$/, ''));
  if (!dir.startsWith('-')) return dir;
  return dir.replace(/-/g, '/');
}

export async function parseSession(file: string): Promise<ParsedSession> {
  const { records: all, stats } = await readRecords(file);

  const chain = mainPathUuids(all);
  const conversation = all.filter(
    (r) => CONVERSATION_TYPES.has(r.type ?? '') && !r.isSidechain,
  );
  let main = conversation.filter((r) => r.uuid && chain.has(r.uuid));

  // If chain reconstruction collapsed (format drift, broken links), fall back
  // to plain file order rather than showing an almost-empty playback.
  if (main.length < conversation.length * 0.5) {
    main = conversation;
  }
  stats.mainPathRecords = main.length;
  stats.offPathRecords = conversation.length - main.length;

  for (const r of all) {
    if (!CONVERSATION_TYPES.has(r.type ?? '')) {
      const t = r.type ?? 'unknown';
      stats.skippedTypes[t] = (stats.skippedTypes[t] ?? 0) + 1;
    }
  }

  // Pair tool_use with tool_result.
  const toolResults = new Map<string, ToolResultRef>();
  for (const r of main) {
    const content = r.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        toolResults.set(block.tool_use_id, {
          record: r,
          block,
          result: (r.toolUseResult ?? undefined) as RawToolUseResult | undefined,
        });
      }
    }
  }

  // Timing, tokens, models.
  const stamps = main.map((r) => r.timestamp).filter(Boolean) as string[];
  stamps.sort();
  const startedAt = stamps[0] ?? new Date(0).toISOString();
  const endedAt = stamps[stamps.length - 1] ?? startedAt;

  let activeMs = 0;
  for (let i = 1; i < stamps.length; i++) {
    const gap = Date.parse(stamps[i]) - Date.parse(stamps[i - 1]);
    if (gap > 0 && gap < IDLE_GAP_MS) activeMs += gap;
  }

  const tokens: SessionTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const models = new Set<string>();
  const versions = new Set<string>();
  // One assistant message is split across several records that repeat the same
  // usage object, so count each message id once.
  const countedMessages = new Set<string>();
  for (const r of main) {
    if (r.version) versions.add(r.version);
    const m = r.message;
    if (!m || r.type !== 'assistant') continue;
    if (m.model && m.model !== '<synthetic>') models.add(m.model);
    const key = m.id ?? r.requestId;
    if (!key || countedMessages.has(key)) continue;
    countedMessages.add(key);
    tokens.input += m.usage?.input_tokens ?? 0;
    tokens.output += m.usage?.output_tokens ?? 0;
    tokens.cacheRead += m.usage?.cache_read_input_tokens ?? 0;
    tokens.cacheWrite += m.usage?.cache_creation_input_tokens ?? 0;
  }

  const facts = collectSessionFacts(all, file);
  const gitBranch = main.find((r) => r.gitBranch)?.gitBranch;
  const sessionId =
    all.find((r) => r.sessionId)?.sessionId ?? basename(file, '.jsonl');

  const meta: SessionMeta = {
    id: sessionId,
    title: facts.title,
    project: facts.project,
    projectName: basename(facts.project),
    cwd: main.find((r) => r.cwd)?.cwd,
    gitBranch,
    entrypoint: facts.entrypoint,
    models: [...models],
    claudeVersions: [...versions],
    startedAt,
    endedAt,
    wallClockMs: Date.parse(endedAt) - Date.parse(startedAt),
    activeMs,
    tokens,
    sourceFile: file,
    sourceBytes: statSync(file).size,
    ...liveness(endedAt, stats.lines),
    subagentCount: countSubagents(join(dirname(file), basename(file, '.jsonl'))),
  };

  return { records: main, toolResults, meta, stats };
}
