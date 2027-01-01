/**
 * Offline story building: group beats into chapters, name them, tag them with
 * a phase, and find the moments where the model struggled.
 *
 * Everything here is derived from the transcript's own shape and the model's
 * own words. No API calls, no cost, works with the machine offline.
 */

import { buildBriefing, findMoments, thinMoments } from '../teach.ts';
import { annotateMoves, findRecoveries, thinMoves } from '../moves.ts';
import type {
  Beat,
  Chapter,
  ChapterSummary,
  Phase,
  Playback,
  Synopsis,
} from '../model.ts';

/** Openers the model uses that carry no information for a chapter title. */
const TITLE_PREFIXES =
  /^(?:i'?ll\s+|i will\s+|let me\s+|now,?\s+i'?ll\s+|now let me\s+|i'?m going to\s+|next,?\s+i'?ll\s+|first,?\s+i'?ll\s+|i am going to\s+|okay[,.—-]\s*|ok[,.—-]\s*|right[,.—-]\s*|sure[,.—-]\s*|got it[,.—-]\s*|good[,.—-]\s*|perfect[,.—-]\s*|done[,.—-]\s*|yes[,.—-]\s*|no[,.—-]\s*)/i;

/**
 * Commands that mean the model was checking its work.
 * Patterns must be specific: a project path alone must never decide a phase.
 */
const VERIFY_RE =
  /(?:\b(?:pytest|vitest|jest|npm (?:run )?(?:test|lint|typecheck)|smoke_check|playwright|simctl|xcrun|adb\s+(?:install|shell|logcat))\b|--headless|Godot\.app|\bgodot\s+--|\bverify_|_test(?:s)?\.|\btests?\/|\bopen -a\b|screenshot)/i;
/** Commands that mean the model was shipping. */
const DELIVER_RE =
  /\b(?:git\s+(?:commit|push|tag)|gh\s+(?:pr|release)|npm\s+publish|docker\s+push|gcloud\s+run\s+deploy|firebase\s+deploy|fastlane|build_(?:android|ios|steam)|bundletool|altool|testflight|--publish|publish|upload)\b/i;

/**
 * Commands are almost always prefixed with `cd <project>`, and a project path
 * can contain words like "godot" or "test" that would otherwise decide the
 * chapter's phase. Drop the prefix before matching.
 */
function classifiableCommand(text: string): string {
  return text.replace(/^\s*cd\s+\S+\s*(?:;|&&)?\s*/i, '');
}

function firstSentence(text: string): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#+\s*/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const m = cleaned.match(/^(.{10,140}?)(?:[.!?](?:\s|$)|$)/);
  const raw = (m ? m[1] : cleaned).trim();
  return raw.length > 92 ? clauseCut(raw, 92) : raw;
}

/**
 * A long sentence makes a bad title. Before cutting it mid-thought and adding
 * an ellipsis, look for a clause boundary — a colon, a semicolon, a dash, or a
 * comma before "so" or "then" — and stop there, which usually leaves the part
 * that names the work.
 */
function clauseCut(raw: string, max: number): string {
  const head = raw.slice(0, max);
  const m = head.match(/^(.{24,}?)(?:[:;]\s|\s[—–-]\s|,\s(?=(?:so|then|and then|which|because|since|but)\b))/);
  if (m) return m[1].trim();
  return `${trimToWord(raw, max)}…`;
}

/**
 * Openings that react to the user rather than name the work. They make honest
 * narration but useless chapter titles, so the prompt is used instead.
 */
const REACTION =
  /^(?:you'?re right|i was wrong|my mistake|good catch|fair (?:challenge|point)|that'?s (?:better|fair|right)|agreed|correct|yes|no|understood|got it|done|exactly|true)\b/i;

/** Cut at the last word boundary before `max`, so no title ends mid-word. */
function trimToWord(s: string, max: number): string {
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:—-]+$/, '');
}

/** Turn the model's own opening line into a chapter title. */
export function titleFromNarration(text: string): string {
  let s = firstSentence(text);
  let prev = '';
  while (s !== prev) {
    prev = s;
    s = s.replace(TITLE_PREFIXES, '').trim();
  }
  if (!s) return '';
  s = s.replace(/[.,;:]+$/, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function titleFromPrompt(text: string): string {
  const s = firstSentence(text);
  if (!s) return 'Untitled step';
  const trimmed = s.length > 80 ? clauseCut(s, 80) : s;
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

export function classifyPhase(beats: Beat[]): Phase {
  const commandLines = beats
    .filter((b) => b.kind === 'command' || b.kind === 'error')
    .map((b) => classifiableCommand(`${b.tool?.detail ?? ''} ${b.tool?.description ?? ''}`));

  const count = (re: RegExp) => commandLines.filter((l) => re.test(l)).length;

  const tooled = beats.filter((b) => b.kind !== 'human' && b.kind !== 'narration');
  if (tooled.length === 0) return 'discuss';

  // Only the three specific phases are scored. Investigation is what a session
  // does by default, so it is the fallback rather than a competitor: almost
  // every command contains a grep or an ls and would otherwise always win.
  const scores: Array<[Phase, number]> = [
    ['implement', 3 * beats.filter((b) => b.kind === 'edit' || b.kind === 'write').length],
    ['deliver', 3 * count(DELIVER_RE) + 4 * beats.filter((b) => b.kind === 'deliverable').length],
    ['verify', 2 * count(VERIFY_RE) + 2 * beats.filter((b) => b.kind === 'screenshot').length],
  ];

  let best: [Phase, number] = ['investigate', 0];
  for (const entry of scores) if (entry[1] > best[1]) best = entry;
  return best[0];
}

function summarize(beats: Beat[]): ChapterSummary {
  const files = new Set<string>();
  let commandsRun = 0;
  let lookups = 0;
  let edits = 0;
  let screenshots = 0;
  let questionsAsked = 0;
  let errors = 0;
  for (const b of beats) {
    if (b.edit?.filePath) files.add(b.edit.filePath);
    if (b.kind === 'command') commandsRun++;
    if (b.kind === 'error') {
      commandsRun++;
      errors++;
    }
    if (b.kind === 'lookup') lookups++;
    if (b.kind === 'edit' || b.kind === 'write') edits++;
    if (b.kind === 'screenshot') screenshots++;
    if (b.kind === 'question') questionsAsked++;
  }
  return {
    filesTouched: [...files],
    commandsRun,
    lookups,
    edits,
    screenshots,
    questionsAsked,
    errors,
  };
}

/**
 * A chapter counts as a struggle when the model reworked the same file several
 * times, or hit an error and kept going. Those are the parts worth watching.
 */
function markStruggle(beats: Beat[]): boolean {
  const perFile = new Map<string, Beat[]>();
  for (const b of beats) {
    if (!b.edit?.filePath) continue;
    const list = perFile.get(b.edit.filePath) ?? [];
    list.push(b);
    perFile.set(b.edit.filePath, list);
  }
  let struggled = false;
  for (const list of perFile.values()) {
    if (list.length >= 3) {
      struggled = true;
      for (const b of list) b.struggle = true;
    }
  }
  const errorIdx = beats.findIndex((b) => b.kind === 'error');
  if (errorIdx >= 0) {
    struggled = true;
    for (const b of beats.slice(errorIdx)) {
      if (b.kind === 'error' || b.kind === 'command') b.struggle = true;
    }
  }
  return struggled;
}

function lastNarration(beats: Beat[]): string | undefined {
  for (let i = beats.length - 1; i >= 0; i--) {
    const b = beats[i];
    if (b.kind === 'narration' && b.text) {
      const para = b.text.split(/\n\s*\n/)[0].trim();
      return para.length > 600 ? `${para.slice(0, 597)}…` : para;
    }
  }
  return undefined;
}

/** Split the beat stream into chapters, one per human prompt. */
/**
 * A narration that announces the next move rather than reporting the last one.
 * These are where the model itself decides a new piece of work begins.
 */
const FORWARD =
  /^(?:now(?:\s|,)|next(?:\s|,)|let me\b|let's\b|i'?ll\b|i am going to\b|i'?m going to\b|time to\b|on to\b|moving on\b|with that\b|first[,\s]|then\b)/i;

/** Long enough that one chapter would hide the shape of the work. */
const SPLIT_ABOVE = 60;
/** No sub-chapter smaller than this, or the split becomes noise. */
const MIN_SEGMENT = 18;
/** Aim for roughly this many beats per sub-chapter. */
const TARGET_SEGMENT = 34;

/**
 * Split one very long run of work into sub-chapters.
 *
 * Chapters are normally one per human prompt, which is right for a
 * conversation and wrong for an autonomous run: a "port this ROM to Godot"
 * prompt produced 277 beats and 42 edits under a single heading, hiding every
 * move inside it. The model narrates its own boundaries as it works ("Now the
 * main game script", "Now let me generate procedural sound effects"), so those
 * are the seams to cut on.
 */
function splitLongGroup(group: Beat[]): Beat[][] {
  if (group.length <= SPLIT_ABOVE) return [group];

  const cuts: number[] = [];
  let sinceCut = 0;
  for (let i = 0; i < group.length; i++) {
    sinceCut++;
    const beat = group[i];
    if (beat.kind !== 'narration' || !beat.text) continue;
    if (i === 0) continue;
    if (!FORWARD.test(beat.text.trimStart())) continue;
    if (sinceCut < MIN_SEGMENT) continue;
    // Only cut where real work follows, not on a closing remark.
    if (group.length - i < MIN_SEGMENT) continue;
    cuts.push(i);
    sinceCut = 0;
  }

  const parts: Beat[][] = [];
  let from = 0;
  for (const cut of cuts) {
    parts.push(group.slice(from, cut));
    from = cut;
  }
  parts.push(group.slice(from));

  // A stretch with no forward-looking narration in it survives the pass above
  // untouched, so a long tail can still come out as one wall. Slice whatever
  // is still oversized evenly: a rough shape beats no shape.
  const sized: Beat[][] = [];
  for (const part of parts) {
    if (part.length <= SPLIT_ABOVE) {
      if (part.length > 0) sized.push(part);
      continue;
    }
    for (let i = 0; i < part.length; i += TARGET_SEGMENT) {
      sized.push(part.slice(i, i + TARGET_SEGMENT));
    }
  }
  return sized;
}

export function buildChapters(beats: Beat[]): Chapter[] {
  const groups: Beat[][] = [];
  let current: Beat[] = [];

  for (const beat of beats) {
    if (beat.kind === 'human' && current.length > 0) {
      groups.push(current);
      current = [];
    }
    current.push(beat);
  }
  if (current.length > 0) groups.push(current);

  const merged: Beat[][] = [];
  for (const group of groups) {
    const prev = merged[merged.length - 1];
    const prompt = group[0]?.kind === 'human' ? group[0].text : undefined;
    const prevPrompt = prev?.[0]?.kind === 'human' ? prev[0].text : undefined;
    if (prev && prompt && prevPrompt && prompt === prevPrompt) {
      // Keep the retry's beats, drop its duplicate prompt card.
      prev.push(...group.slice(1));
      continue;
    }
    merged.push(group);
  }

  // An autonomous stretch becomes several chapters, cut where the model said
  // it was moving on. The first keeps the prompt; the rest are continuations.
  const split: Array<{ beats: Beat[]; part?: number; parts?: number }> = [];
  for (const group of merged) {
    const pieces = splitLongGroup(group);
    if (pieces.length === 1) {
      split.push({ beats: pieces[0] });
      continue;
    }
    pieces.forEach((piece, n) => {
      split.push({ beats: piece, part: n + 1, parts: pieces.length });
    });
  }

  const seenPhase = new Map<Phase, number>();
  const built: Chapter[] = split.map((entry, i) => {
    const group = entry.beats;
    const prompt = group[0]?.kind === 'human' ? group[0].text : undefined;
    const body = group.filter((b) => b.kind !== 'human');
    const firstSay = body.find((b) => b.kind === 'narration' && b.text)?.text;

    let title = firstSay ? titleFromNarration(firstSay) : '';
    // A title that only reacts ("You're right — I was wrong") tells a viewer
    // nothing about what the step was for; the request does.
    if (title && (REACTION.test(title) || title.length < 18) && prompt) title = '';
    if (!title && prompt) title = titleFromPrompt(prompt);
    if (!title) title = `Step ${i + 1}`;

    const stamps = group.map((b) => b.ts).filter(Boolean).sort();
    const startedAt = stamps[0] ?? '';
    const endedAt = stamps[stamps.length - 1] ?? startedAt;
    const struggle = markStruggle(body);

    const chapter: Chapter = {
      id: `ch-${i + 1}`,
      index: i + 1,
      title,
      phase: classifyPhase(group),
      startedAt,
      endedAt,
      durationMs:
        startedAt && endedAt ? Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) : 0,
      prompt,
      outcome: lastNarration(body),
      beats: group,
      summary: summarize(body),
      struggle: struggle || undefined,
      briefing: { asked: '', did: '', why: '' },
      moments: [],
      part: entry.part,
      parts: entry.parts,
    };
    const seen = seenPhase.get(chapter.phase) ?? 0;
    seenPhase.set(chapter.phase, seen + 1);
    chapter.briefing = buildBriefing(chapter, seen);
    annotateMoves(chapter);
    chapter.recoveries = findRecoveries(chapter);
    if (!chapter.recoveries.length) delete chapter.recoveries;
    chapter.moments = findMoments(chapter);
    return chapter;
  });

  thinMoments(built);
  thinMoves(built);
  return built;
}

export function buildSynopsis(chapters: Chapter[], title: string): Synopsis {
  const files = new Set<string>();
  const totals = {
    chapters: chapters.length,
    beats: 0,
    commands: 0,
    lookups: 0,
    edits: 0,
    screenshots: 0,
    questions: 0,
    errors: 0,
  };
  for (const c of chapters) {
    totals.beats += c.beats.length;
    totals.commands += c.summary.commandsRun;
    totals.lookups += c.summary.lookups;
    totals.edits += c.summary.edits;
    totals.screenshots += c.summary.screenshots;
    totals.questions += c.summary.questionsAsked;
    totals.errors += c.summary.errors;
    for (const f of c.summary.filesTouched) files.add(f);
  }

  const firstPrompt = chapters.find((c) => c.prompt)?.prompt;

  const order: Phase[] = ['investigate', 'implement', 'verify', 'deliver', 'discuss'];
  const phaseMix = order
    .map((phase) => {
      const own = chapters.filter((c) => c.phase === phase);
      const beats = own.reduce((n, c) => n + c.beats.length, 0);
      return {
        phase,
        chapters: own.length,
        beats,
        share: totals.beats ? beats / totals.beats : 0,
      };
    })
    .filter((m) => m.chapters > 0);

  const recoveries = chapters.flatMap((c) => c.recoveries ?? []);

  return {
    headline: title,
    firstPrompt,
    phaseSequence: dedupeAdjacent(chapters.map((c) => c.phase)),
    phaseMix,
    filesTouched: [...files],
    totals,
    recoveries: recoveries.length ? recoveries : undefined,
  };
}

function dedupeAdjacent<T>(items: T[]): T[] {
  return items.filter((x, i) => i === 0 || x !== items[i - 1]);
}

/** Convenience used by tests: chapters + synopsis in one call. */
export function buildStory(beats: Beat[], title: string): Pick<Playback, 'chapters' | 'synopsis'> {
  const chapters = buildChapters(beats);
  return { chapters, synopsis: buildSynopsis(chapters, title) };
}
