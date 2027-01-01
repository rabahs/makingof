/**
 * Scope: tell part of a session.
 *
 * A long session often holds more than one story. A session can begin as one
 * project and turn into another; a write-up of the second must not open on
 * the first. `--from` and `--to` keep the chapters in
 * between, by chapter number or by date.
 *
 * What is left out is said, never hidden: the playback records the bounds and
 * how many chapters the whole session had, and every page shows it.
 */

import { buildSynopsis } from './story/heuristic.ts';
import type { Chapter, Playback, PlaybackScope } from './model.ts';

export interface ScopeRequest {
  from?: string;
  to?: string;
}

type Bound = { chapter: number } | { time: number; dateOnly: boolean } | { text: string };

/**
 * A chapter number ("41"), a date ("2026-11-09", or a full ISO time), or words
 * from the message where the story starts or ends ("make it look real"): people
 * remember the moment by what they said, not by when.
 */
export function parseBound(value: string, edge: 'from' | 'to'): Bound {
  const v = value.trim();
  if (/^\d+$/.test(v)) return { chapter: Number(v) };
  if (!/^\d{4}-\d{2}-\d{2}/.test(v)) return { text: v.toLowerCase() };
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(v);
  // A bare date means the whole of that day on this machine's clock.
  const t = dateOnly ? new Date(`${v}T${edge === 'from' ? '00:00:00' : '23:59:59.999'}`).getTime() : Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`--${edge} must be a chapter number, a date like 2026-11-09, or words from a message, not "${value}".`);
  return { time: t, dateOnly };
}

function after(c: Chapter, b: Exclude<Bound, { text: string }>): boolean {
  return 'chapter' in b ? c.index >= b.chapter : Date.parse(c.endedAt) >= b.time;
}

function before(c: Chapter, b: Exclude<Bound, { text: string }>): boolean {
  return 'chapter' in b ? c.index <= b.chapter : Date.parse(c.startedAt) <= b.time;
}

/** Words become the chapter of the first message that contains them; for --to, the last chapter answering it. */
function resolveText(all: Chapter[], b: Bound, edge: 'from' | 'to', raw: string): Exclude<Bound, { text: string }> {
  if (!('text' in b)) return b;
  const i = all.findIndex((c) => c.prompt?.toLowerCase().includes(b.text));
  if (i < 0) throw new Error(`No message in this session says "${raw}". Use words from the message, a chapter number or a date.`);
  if (edge === 'from') return { chapter: all[i].index };
  let j = i;
  while (j + 1 < all.length && !all[j + 1].prompt) j++;
  return { chapter: all[j].index };
}

/**
 * The playback narrowed to the chapters inside the bounds. Chapters keep their
 * own numbers, so a page can say "chapter 41" and mean the same thing as the
 * full playback. The session's dates become the scope's, and the full
 * session's are kept on `scope`.
 */
export function scopePlayback(playback: Playback, req: ScopeRequest): Playback {
  if (!req.from && !req.to) return playback;
  const all = playback.chapters;
  const from = req.from ? resolveText(all, parseBound(req.from, 'from'), 'from', req.from) : undefined;
  const to = req.to ? resolveText(all, parseBound(req.to, 'to'), 'to', req.to) : undefined;
  const kept = all.filter((c) => (!from || after(c, from)) && (!to || before(c, to)));
  if (kept.length === 0) {
    const range = `${all[0]?.index ?? 0}–${all.at(-1)?.index ?? 0}, ${all[0]?.startedAt.slice(0, 10) ?? '?'} to ${all.at(-1)?.endedAt.slice(0, 10) ?? '?'}`;
    throw new Error(`Nothing in this session falls between ${req.from ?? 'the start'} and ${req.to ?? 'the end'}. It has chapters ${range}.`);
  }
  const first = kept[0];
  const last = kept[kept.length - 1];
  const scope: PlaybackScope = {
    fromChapter: first.index,
    toChapter: last.index,
    chapters: kept.length,
    of: all.length,
    sessionStartedAt: playback.session.startedAt,
    sessionEndedAt: playback.session.endedAt,
  };
  return {
    ...playback,
    chapters: kept,
    synopsis: buildSynopsis(kept, playback.session.title),
    session: { ...playback.session, startedAt: first.startedAt, endedAt: last.endedAt },
    scope,
  };
}

/** "chapters 41–112 of 419", for every page that shows part of a session. */
export function scopeLine(scope: PlaybackScope): string {
  return scope.chapters === 1
    ? `chapter ${scope.fromChapter} of ${scope.of}`
    : `chapters ${scope.fromChapter}–${scope.toChapter} of ${scope.of}`;
}
