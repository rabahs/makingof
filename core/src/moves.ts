/**
 * The moves grammar: why each step follows the last.
 *
 * A reader who can read code still cannot see the method. Why is a search
 * followed by a read, why does a read precede an edit, why was a command run
 * again after it failed, what is a dry run for. Most of what an agent does
 * follows a small grammar that can be recognised from the tool sequence, and
 * the reason for each move is a fact about how Claude Code works, not a guess
 * about what the model wanted. So the note attached to a move is fixed per
 * kind and never mentions the session: no file names, no goals, no motives.
 * Where a specific helps, the viewer prints the beat's own description.
 *
 * Detection keys on the model's own description and the raw command text, not
 * on the plain-English explanation, which is itself a reading.
 */

import type { Beat, Chapter, FailureClass, Move, MoveKind, Recovery } from './model.ts';
import { REFUSED, SESSION, TIMEOUT } from './outcome.ts';

interface Rule {
  kind: MoveKind;
  label: string;
  note: string;
  /** Return the beat this move answers, `true` for a move with no antecedent, or nothing. */
  detect: (beats: Beat[], i: number) => Beat | true | undefined;
}

// ---- what a beat is ------------------------------------------------------

const isAct = (b: Beat): boolean => b.kind !== 'narration' && b.kind !== 'human';
const isCmd = (b: Beat): boolean => b.kind === 'command' || b.kind === 'error';
const isChange = (b: Beat): boolean => b.kind === 'edit' || b.kind === 'write';

/** Most tool calls are Bash, so search and read are read off the explained intent too. */
const isSearch = (b: Beat): boolean =>
  (b.kind === 'read' && /^(?:Grep|Glob)$/.test(b.tool?.name ?? '')) ||
  (b.kind === 'command' && b.explain?.intent === 'search');
const isRead = (b: Beat): boolean =>
  (b.kind === 'read' && !isSearch(b)) || (b.kind === 'command' && b.explain?.intent === 'read');

const detail = (b: Beat): string => b.tool?.detail ?? '';
const desc = (b: Beat): string => b.tool?.description ?? '';
const result = (b: Beat): string => b.tool?.resultPreview ?? b.text ?? '';
const firstLine = (s: string): string => s.split('\n')[0].trim();
const base = (p: string): string => p.split('/').pop() ?? p;

/** Basenames of anything that looks like a script or data file in the command text. */
function filesIn(text: string): string[] {
  return [...text.matchAll(/[\w.@+-]+\.(?:py|js|ts|mjs|sh|gd|rb|txt|json|csv|tcl|go|rs)\b/g)].map((m) =>
    base(m[0]),
  );
}

/** The same thing tried again: same description, same first line, or same script. */
function sameCommand(a: Beat, b: Beat): boolean {
  if (desc(a) && desc(a) === desc(b)) return true;
  const la = firstLine(detail(a));
  if (la && la === firstLine(detail(b))) return true;
  const fa = filesIn(detail(a));
  return fa.length > 0 && filesIn(detail(b)).some((f) => fa.includes(f));
}

/** The command printed nothing worth reasoning from. */
function emptyResult(b: Beat): boolean {
  const r = result(b).trim();
  return !r || /^\(Bash completed with no output\)$|^(?:EXIT|exit)=0$/.test(r);
}

/** The previous `k` acts, nearest first, skipping talk. */
function prevActs(beats: Beat[], i: number, k: number): Beat[] {
  const out: Beat[] = [];
  for (let j = i - 1; j >= 0 && out.length < k; j--) if (isAct(beats[j])) out.push(beats[j]);
  return out;
}

// ---- how an error reads ---------------------------------------------------
//
// The classifiers live in outcome.ts, shared with the filter, which decides
// what a reader is shown instead of the harness's own text.

const DRY = /\bdry.?run\b|--dry-run\b|--plan\b|--check\b|--noop\b|--no-commit\b/i;
const COMMIT = /--commit\b|--apply\b|--yes\b|--force\b|--execute\b|--live\b/i;
const VERIFYING = /\b(?:verify|verified|confirm|check|state|status)\b/i;
// `2>&1` on its own is not instrumentation — it is on half of all commands —
// but sending stderr to a file, or printing the exit code, is.
const INSTRUMENT =
  /\bls -la?\b|\btest -[fed]\b|\bstat\b|--verbose\b|\s-x\b|2>\s*(?!&1)\S+|\btee\b|\becho\s+"?(?:EXIT|exit|---)|set -x|\b(?:head|tail|cat)\b[^|]*\.(?:log|err|out|txt)\b/;

// ---- the rules, in order of precedence ----------------------------------

export const RULES: Rule[] = [
  {
    kind: 'refused',
    label: 'Refused by the harness',
    note:
      'The command never ran. Claude Code\'s permission layer refused it and handed the refusal back as the tool result, so the model reads that text and has to decide what to do instead.',
    detect: (beats, i) => (beats[i].kind === 'error' && (beats[i].tool?.refused || REFUSED.test(result(beats[i]))) ? true : undefined),
  },
  {
    kind: 'timed-out',
    label: 'Killed at the time limit',
    note:
      'Claude Code stops a command at its time limit and returns whatever it had printed so far. The model sees the partial output, not the reason it was slow.',
    detect: (beats, i) => (beats[i].kind === 'error' && TIMEOUT.test(result(beats[i])) ? true : undefined),
  },
  {
    kind: 'session-error',
    label: 'Not the model',
    note:
      'This is the session itself failing, not a decision. Nothing the model did caused it, and it gets no tool result to react to.',
    detect: (beats, i) => {
      const b = beats[i];
      return b.kind === 'error' && (!b.tool || SESSION.test(result(b))) ? true : undefined;
    },
  },
  {
    kind: 'failed',
    label: 'Failed',
    note:
      'The command ran and failed. What came back is exactly the text it printed; the model has no other view of what went wrong than that output.',
    detect: (beats, i) => (beats[i].kind === 'error' ? true : undefined),
  },
  {
    kind: 'compaction',
    label: 'Context compacted',
    note:
      'The conversation grew past the context window, so Claude Code replaced the earlier turns with a summary. From here the model holds that summary, not the original tool results; details it knew may have to be re-read.',
    detect: (beats, i) => (beats[i].kind === 'compaction' ? true : undefined),
  },
  {
    kind: 'delegated',
    label: 'Sub-agent',
    note:
      'A separate model run with its own context, given a prompt and returning a report. Only the report comes back as a tool result; none of its reads or commands are in this transcript.',
    detect: (beats, i) =>
      beats[i].tool?.name === 'Task' || beats[i].kind === 'background' ? true : undefined,
  },
  {
    kind: 'asked',
    label: 'Handed back',
    note:
      'A question is a tool call whose result is your answer. The model has returned control; nothing runs until the reply arrives as the next message.',
    detect: (beats, i) => (beats[i].kind === 'question' ? true : undefined),
  },
  {
    kind: 'retry',
    label: 'Retry',
    note:
      'The failure text came back as a tool result and that is all the model has to go on. This is the same command again, with whatever it changed in between.',
    detect: (beats, i) => {
      const b = beats[i];
      if (!isCmd(b)) return undefined;
      const recent = prevActs(beats, i, 4);
      const err = recent.find((p) => p.kind === 'error' && sameCommand(p, b));
      if (!err) return undefined;
      const between = recent.slice(0, recent.indexOf(err)).filter(isChange).length;
      return between <= 1 ? err : undefined;
    },
  },
  {
    kind: 'dry-run',
    label: 'Dry run',
    note:
      'A dry run asks the tool to report what it would do without doing it. The plan comes back as a tool result the model can read before running it for real. For anything that cannot be undone, this is the only rehearsal available.',
    detect: (beats, i) =>
      isCmd(beats[i]) && DRY.test(`${desc(beats[i])} ${detail(beats[i])}`) ? true : undefined,
  },
  {
    kind: 'for-real',
    label: 'For real',
    note:
      'The same command without the rehearsal flag. Everything after this result has actually happened.',
    detect: (beats, i) => {
      const b = beats[i];
      if (!isCmd(b) || DRY.test(`${desc(b)} ${detail(b)}`)) return undefined;
      const dry = prevActs(beats, i, 4).find(
        (p) => isCmd(p) && DRY.test(`${desc(p)} ${detail(p)}`) && sameCommand(p, b),
      );
      if (!dry) return undefined;
      return COMMIT.test(detail(b)) || !DRY.test(detail(b)) ? dry : undefined;
    },
  },
  {
    kind: 'verify-after',
    label: 'Verify',
    note:
      'A command\'s result only says what it printed. Whether the change took effect is a separate question, answered by asking the system for its state afterwards.',
    detect: (beats, i) => {
      const b = beats[i];
      if (!isCmd(b)) return undefined;
      const checks =
        VERIFYING.test(desc(b)) || b.explain?.intent === 'verify' || b.explain?.intent === 'inspect';
      if (!checks) return undefined;
      return prevActs(beats, i, 2).find(
        (p) => p.move?.kind === 'for-real' || p.explain?.intent === 'ship',
      );
    },
  },
  {
    kind: 'look-closer',
    label: 'Look closer',
    note:
      'The previous result gave the model nothing to reason from. Its only way to see more is to run a command whose output shows more: capture the error stream, print the exit code, list the directory it assumed was there.',
    detect: (beats, i) => {
      const b = beats[i];
      if (!isCmd(b) || !INSTRUMENT.test(detail(b))) return undefined;
      return prevActs(beats, i, 3).find((p) => isCmd(p) && (p.kind === 'error' || emptyResult(p)));
    },
  },
  {
    kind: 'built-a-tool',
    label: 'Built a tool',
    note:
      'The model cannot call an API or compute a table directly; every action is a tool call. Writing a script and running it turns a question into a tool result it can quote instead of estimate.',
    detect: (beats, i) => {
      const b = beats[i];
      if (!isCmd(b)) return undefined;
      // Written and run in one command: this beat is the moment.
      if (/^Wrote and ran/.test(b.explain?.headline ?? '')) return true;
      const ran = filesIn(detail(b));
      if (!ran.length) return undefined;
      const recent = prevActs(beats, i, 2);
      for (const p of recent) {
        const wrote =
          (p.kind === 'write' && p.edit?.created && [base(p.edit.filePath)]) ||
          (isCmd(p) && /^Wrote a new file/.test(p.explain?.headline ?? '') && filesIn(detail(p)));
        if (!wrote || !wrote.some((f) => ran.includes(f))) continue;
        // Only the first run: a later command running the same file is use, not construction.
        const between = recent.slice(0, recent.indexOf(p));
        if (between.some((q) => isCmd(q) && filesIn(detail(q)).some((f) => ran.includes(f)))) return undefined;
        return p;
      }
      return undefined;
    },
  },
  {
    kind: 'edit-then-run',
    label: 'Run after edit',
    note:
      'An edit is text until something executes it. This is the first time the changed file runs, so this result is the first evidence the change did what it was meant to.',
    detect: (beats, i) => {
      const b = beats[i];
      if (b.kind !== 'command') return undefined;
      const recent = prevActs(beats, i, 2);
      const changed = recent.find(isChange);
      if (!changed?.edit) return undefined;
      const file = base(changed.edit.filePath);
      // "The first time the changed file runs" must be true: nothing ran it in between.
      const between = recent.slice(0, recent.indexOf(changed));
      if (between.some((q) => isCmd(q) && filesIn(detail(q)).includes(file))) return undefined;
      // A command that names files must name the changed one; a command that
      // names none (a test suite, a build) counts by what it does.
      const named = filesIn(detail(b));
      const intent = b.explain?.intent;
      const runs = named.length
        ? named.includes(file)
        : intent === 'run' || intent === 'verify' || intent === 'build';
      return runs ? changed : undefined;
    },
  },
  {
    kind: 'read-then-edit',
    label: 'Read before Edit',
    note:
      'Edit works by exact string replacement: the call carries the current text and the replacement, and it fails if the current text is not in the file. Reading first is how the model gets the exact bytes.',
    detect: (beats, i) => {
      const b = beats[i];
      if (b.kind !== 'edit' || !b.edit) return undefined;
      const file = b.edit.filePath;
      // Only the first edit of a file in the chapter: the point is made once.
      for (let j = 0; j < i; j++) if (beats[j].kind === 'edit' && beats[j].edit?.filePath === file) return undefined;
      return prevActs(beats, i, 6).find(
        (p) => isRead(p) && ((p.files ?? []).includes(file) || filesIn(detail(p)).includes(base(file))),
      );
    },
  },
  {
    kind: 'search-then-read',
    label: 'Search, then read',
    note:
      'A search returns file names and line numbers, not code. The model only gets what a tool result contains, so it reads the region before it can reason about it.',
    detect: (beats, i) => {
      if (!isRead(beats[i])) return undefined;
      const prev = prevActs(beats, i, 1)[0];
      return prev && isSearch(prev) && !emptyResult(prev) ? prev : undefined;
    },
  },
  {
    kind: 'looked-at-it',
    label: 'Looked at it',
    note:
      'The image comes back inside the tool result, so the model sees the rendered thing rather than trusting the code that draws it.',
    detect: (beats, i) => {
      if (beats[i].kind !== 'screenshot') return undefined;
      return prevActs(beats, i, 3).find((p) => p.kind === 'command');
    },
  },
];

const BY_KIND = new Map(RULES.map((r) => [r.kind, r]));

/** Attach at most one move to each beat of a chapter. Earlier rules win. */
export function annotateMoves(chapter: Chapter): void {
  const beats = chapter.beats;
  for (let i = 0; i < beats.length; i++) {
    const b = beats[i];
    // A collapsed run of identical commands is one card; only a retry makes sense on it.
    const allowed = (b.repeated ?? 1) > 1 ? RULES.filter((r) => r.kind === 'retry') : RULES;
    for (const rule of allowed) {
      const hit = rule.detect(beats, i);
      if (!hit) continue;
      b.move = { kind: rule.kind, label: rule.label, note: rule.note };
      if (hit !== true) b.move.from = hit.id;
      break;
    }
  }
}

/**
 * How much a kind deserves its sentence. Lower is more instructive. The
 * failures and protocol events are what a reader most needs explained; the
 * everyday moves recur constantly and after two showings the note is wallpaper.
 */
const TIER: Record<MoveKind, number> = {
  refused: 0, failed: 0, 'timed-out': 0, 'session-error': 0,
  compaction: 0, delegated: 0, asked: 0,
  retry: 1, 'dry-run': 1, 'for-real': 1, 'verify-after': 1,
  'look-closer': 2,
  'search-then-read': 3, 'read-then-edit': 3, 'edit-then-run': 3, 'looked-at-it': 3, 'built-a-tool': 3,
};
/** Notes kept per kind across a session; absent means every showing keeps its note. */
const PER_SESSION: Partial<Record<MoveKind, number>> = {
  'look-closer': 3,
  'search-then-read': 2, 'read-then-edit': 2, 'edit-then-run': 2, 'looked-at-it': 2, 'built-a-tool': 2,
};
const NOTES_PER_CHAPTER = 8;

/**
 * Spend the note budget. The chip stays on every move; the sentence is kept by
 * tier, then by order, within a per-session allowance for the common kinds and
 * a cap per chapter so a dense one does not become a wall of explanation.
 */
export function thinMoves(chapters: Chapter[]): void {
  const shown = new Map<MoveKind, number>();
  for (const chapter of chapters) {
    let noted = 0;
    const order = new Map(chapter.beats.map((b, i) => [b, i]));
    const moves = chapter.beats
      .filter((b) => b.move)
      .sort((a, b) => TIER[a.move!.kind] - TIER[b.move!.kind] || order.get(a)! - order.get(b)!);
    for (const b of moves) {
      const m = b.move!;
      const n = shown.get(m.kind) ?? 0;
      shown.set(m.kind, n + 1);
      const allowance = PER_SESSION[m.kind];
      const over = allowance !== undefined && n >= allowance;
      if (over || noted >= NOTES_PER_CHAPTER) delete m.note;
      else noted++;
    }
  }
}

/** The fixed text for a kind, so a viewer or a test can check nothing else was written. */
export function moveText(kind: MoveKind): { label: string; note: string } | undefined {
  const r = BY_KIND.get(kind);
  return r ? { label: r.label, note: r.note } : undefined;
}

// ---- failures as curriculum -----------------------------------------------

/** The same classification the error moves use, as a word. */
export function classifyFailure(b: Beat): FailureClass {
  const r = result(b);
  if (!b.tool || SESSION.test(r)) return 'session';
  if (b.tool?.refused || REFUSED.test(r)) return 'refused';
  if (TIMEOUT.test(r)) return 'timed-out';
  return 'command';
}

const MAX_STEPS = 6;

/** What a beat was doing, in its own words. */
function whatOf(b: Beat): string {
  if (desc(b)) return desc(b);
  if (b.explain?.headline) return b.explain.headline;
  if (b.edit) return `${b.kind === 'write' ? 'Wrote' : 'Edited'} ${base(b.edit.filePath)}`;
  if (b.kind === 'error' && !b.tool) return 'the session itself';
  if (b.kind === 'screenshot') return 'Looked at a screenshot';
  if (b.kind === 'question') return 'Asked you to decide';
  return b.kind;
}

/**
 * For every failure in a chapter: what failed, what it said next, what it did
 * about it, and how that ended. The run is bounded on its own — the next
 * rerun of the same command, the next human turn, or six steps — because the
 * chapter's struggle flag marks everything after the first error to the end.
 */
export function findRecoveries(chapter: Chapter): Recovery[] {
  const beats = chapter.beats;
  const out: Recovery[] = [];
  for (let i = 0; i < beats.length; i++) {
    const e = beats[i];
    if (e.kind !== 'error') continue;
    const rec: Recovery = {
      id: `rec-${chapter.index}-${out.length + 1}`,
      chapterIndex: chapter.index,
      failedBeatId: e.id,
      what: whatOf(e),
      failure: classifyFailure(e),
      failureText: firstLine(result(e)).slice(0, 160),
      steps: [],
      outcome: 'moved-on',
    };
    let acts = 0;
    for (let j = i + 1; j < beats.length; j++) {
      const b = beats[j];
      if (b.kind === 'human') {
        rec.outcome = 'unresolved';
        break;
      }
      if (b.kind === 'narration') {
        if (!rec.said && b.text) rec.said = firstSentence(b.text);
        continue;
      }
      if (!isAct(b)) continue;
      if (isChange(b) && b.edit && !rec.changed) {
        rec.changed = { file: base(b.edit.filePath), added: b.edit.added, removed: b.edit.removed };
      }
      rec.steps.push({ beatId: b.id, what: whatOf(b), move: b.move?.kind });
      if (isCmd(b) && b.kind !== 'error' && sameCommand(e, b)) {
        rec.resolvedBeatId = b.id;
        rec.outcome = 'succeeded';
        break;
      }
      if (++acts >= MAX_STEPS) break;
    }
    out.push(rec);
  }
  return out;
}

function firstSentence(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = flat.match(/^.*?[.!?](?=\s|$)/);
  return (m ? m[0] : flat).slice(0, 200);
}
