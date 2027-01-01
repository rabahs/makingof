/**
 * The spine of a story: the turns where the person pushed back, the model
 * admitted something, or the work changed direction.
 *
 * The overview chooses milestones by what the work produced, and on a long
 * session that picks commits and tags. A making-of is told from the other
 * side: its best moments are usually a pointed question from the author and
 * the model's admission that something was its own invention. Both are
 * visible in the text, so they are found by reading it, not by a model.
 *
 * Everything here reads a playback that is already redacted.
 */

import type { Chapter, Playback } from '../model.ts';
import { modelName } from '../markdown.ts';

/** One exchange: the person's message and every chapter that answered it. */
export interface Turn {
  id: string;
  chapters: Chapter[];
  prompt: string;
  at: string;
  endedAt: string;
}

export type TurnKind = 'brief' | 'pushback' | 'admission' | 'direction' | 'question' | 'last';

export interface TurningPoint {
  id: string;
  /** First and last chapter of the turn. */
  chapter: number;
  toChapter: number;
  at: string;
  endedAt: string;
  kinds: TurnKind[];
  score: number;
  /** The person's message, verbatim (redacted). */
  prompt: string;
  /** What the model said first, and its final report for this turn. */
  firstReply?: string;
  report?: string;
  /** Sentences from the model in this turn worth quoting. */
  aiQuotes: string[];
}

export interface StoryFacts {
  tool: string;
  models: string[];
  sessions: number;
  from: string;
  to: string;
  /** Calendar dates on this machine's clock, which is how the author remembers them. */
  fromDate: string;
  toDate: string;
  days: number;
  /** Messages the person typed; automatic summaries are not counted. */
  prompts: number;
  /** Messages that pushed back or corrected. */
  corrections: number;
  /** Replies in which the model admitted an invention or a mistake. */
  admissions: number;
  chapters: number;
  steps: number;
  commands: number;
  edits: number;
  screenshots: number;
  /** Times the session filled its context window and summarised itself. */
  contextResets: number;
  scope?: { fromChapter: number; toChapter: number; of: number };
}

const PUSHBACK_STRONG: RegExp[] = [
  /\bare (?:you|u) sure\b/i,
  /\bi (?:did ?not|didn'?t|did no|never) ask/i,
  /\bstill (?:don'?t|do not|doesn'?t|not|see)\b/i,
  /\b(?:does|do|doesn'?t|don'?t)(?: not)? make sense\b/i,
  /\bnot (?:right|correct|accurate|true|what i)\b/i,
  /\bwhy (?:did|are|is|do|there) /i,
  /\bi (?:don'?t|do not|dont) (?:like|want)\b/i,
  /\b(?:don'?t|do not) want invented\b/i,
  /\bnot accepted\b/i,
  /\bchall?enge (?:the|that|this|your|you on|it)\b/i,
  /\bwrong\b/i,
  /\bare you serious\b/i,
];

const PUSHBACK_WEAK: RegExp[] = [
  /\bnoticed\b/i,
  /\bseems? (?:wrong|off|different|plain|empty|basic|slow)\b/i,
  /\bi (?:still )?(?:see|feel)\b/i,
  /\b(?:flicker|jitter|broken|bug)\w*\b/i,
  /\bnot (?:very|good|working)\b/i,
];

const ADMISSION: RegExp[] = [
  /\bmy (?:own )?invention\b/i,
  /\bi (?:made|invented) (?:that|it|them|this|those) up\b/i,
  /\byou(?:'re| are| were) right\b/i,
  /\bi was wrong\b/i,
  /\bthat was (?:a|my) mistake\b/i,
  /\bi should have\b/i,
  /\bi (?:had )?assumed\b/i,
  /\bwas invented\b/i,
  /\bno evidence\b/i,
];

const DIRECTION: RegExp[] = [
  /\b(?:let'?s|lets) (?:go|move|try|do|build|start)\b/i,
  /\bgo (?:ahead )?with your recommendation\b/i,
  /\bwhat (?:do you think|is your recommendation|is the best|is next)\b/i,
  /\bend goal\b/i,
  /\binstead\b/i,
  /\bhow (?:about|can we|would)\b/i,
];

const count = (res: RegExp[], s: string) => res.reduce((n, re) => n + (re.test(s) ? 1 : 0), 0);

function narrationOf(chapters: Chapter[]): string[] {
  return chapters.flatMap((c) => c.beats.filter((b) => b.kind === 'narration' && b.text).map((b) => b.text!.trim()));
}

/** Split a reply into sentences, without breaking on "e.g." or "3.5". */
function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z"“(])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 20 && s.length <= 320);
}

/**
 * What the person actually typed. The harness wraps or prefixes some messages
 * (an IDE notice, a system reminder, a marker before an automatic summary);
 * those are not the person's words. A message that is nothing but an
 * automatic summary is not a message at all.
 */
export function cleanPrompt(raw: string): string {
  const s = raw
    .replace(/<(ide_opened_file|ide_selection|system-reminder|local-command-caveat|command-[a-z]+)>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[a-z][\w-]*\/>/g, ' ')
    .trim();
  if (/This session is being continued from a previous conversation|^The summarized conversation included/.test(s.slice(0, 600))) return '';
  if (/^(Caveat:|\[Request interrupted)/.test(s)) return '';
  return s;
}

/** The person's messages, each with the chapters that answered it. */
export function turnsOf(playback: Playback): Turn[] {
  const turns: Turn[] = [];
  for (const c of playback.chapters) {
    const prompt = c.prompt ? cleanPrompt(c.prompt) : '';
    if (prompt) {
      turns.push({ id: `t${turns.length + 1}`, chapters: [c], prompt, at: c.startedAt, endedAt: c.endedAt });
    } else if (turns.length) {
      const t = turns[turns.length - 1];
      t.chapters.push(c);
      t.endedAt = c.endedAt;
    }
  }
  return turns;
}

function isPushback(prompt: string): boolean {
  return count(PUSHBACK_STRONG, prompt) > 0;
}

/** Every turn, scored; the highest are the story's turning points. */
export function scoreTurns(turns: Turn[], mediaPerTurn: Map<string, number> = new Map()): TurningPoint[] {
  return turns.map((t, i) => {
    const said = narrationOf(t.chapters);
    const all = said.join('\n');
    const kinds: TurnKind[] = [];
    let score = 0;
    const strong = count(PUSHBACK_STRONG, t.prompt);
    const weak = count(PUSHBACK_WEAK, t.prompt);
    if (strong) { kinds.push('pushback'); score += 10 + 3 * (strong - 1); }
    score += 3 * weak;
    const admitted = count(ADMISSION, all);
    if (admitted) { kinds.push('admission'); score += 8 + 2 * Math.min(admitted - 1, 3); }
    const dir = count(DIRECTION, t.prompt);
    if (dir) { kinds.push('direction'); score += 4 * dir; }
    if (t.chapters.some((c) => c.beats.some((b) => b.kind === 'question'))) { kinds.push('question'); score += 3; }
    if (i === 0) { kinds.push('brief'); score += 25; }
    if (i === turns.length - 1 && i > 0) { kinds.push('last'); score += 8; }
    score += Math.min(6, Math.floor(t.prompt.length / 150));
    score += 4 * Math.min(2, mediaPerTurn.get(t.id) ?? 0);
    // A one-word go-ahead carries no story of its own.
    if (t.prompt.length < 12 && !kinds.includes('brief')) score = Math.min(score, 1);

    const aiQuotes = sentences(all)
      .map((s) => ({ s, w: count(ADMISSION, s) * 5 + (/\b(?:because|rather than|instead|so that|which means)\b/i.test(s) ? 2 : 0) }))
      .filter((x) => x.w > 0)
      .sort((a, b) => b.w - a.w)
      .slice(0, 4)
      .map((x) => x.s);

    return {
      id: t.id,
      chapter: t.chapters[0].index,
      toChapter: t.chapters[t.chapters.length - 1].index,
      at: t.at,
      endedAt: t.endedAt,
      kinds,
      score,
      prompt: t.prompt,
      firstReply: said[0],
      report: said.length > 1 ? said[said.length - 1] : undefined,
      aiQuotes,
    };
  });
}

/** How many turning points a session of this many messages can carry. */
export function spineTarget(prompts: number): number {
  return Math.max(4, Math.min(12, Math.round(Math.sqrt(prompts) * 1.1)));
}

/**
 * The turning points, in the order they happened: the brief, then the
 * highest-scoring turns, never two neighbours when a farther one scores close.
 */
export function pickSpine(points: TurningPoint[], target = spineTarget(points.length)): TurningPoint[] {
  if (points.length <= target) return points.filter((p) => p.score > 1 || p.kinds.includes('brief'));
  const chosen = new Set<number>([0]);
  const order = points.map((p, i) => ({ p, i })).sort((a, b) => b.p.score - a.p.score);
  for (const { p, i } of order) {
    if (chosen.size >= target) break;
    if (chosen.has(i) || p.score <= 1) continue;
    const neighbour = chosen.has(i - 1) || chosen.has(i + 1);
    if (neighbour && p.score < 18) continue;
    chosen.add(i);
  }
  return [...chosen].sort((a, b) => a - b).map((i) => points[i]);
}

export function factsOf(playback: Playback, turns: Turn[], points: TurningPoint[]): StoryFacts {
  const t = playback.synopsis.totals;
  const from = playback.session.startedAt;
  const to = playback.session.endedAt;
  // Local dates: a session begun on the evening of the 24th is the 24th to its author, whatever UTC says.
  const local = (iso: string) => new Date(iso).toLocaleDateString('en-CA');
  const fromDate = local(from);
  const toDate = local(to);
  const days = Math.max(1, Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000) + 1);
  return {
    tool: 'Claude Code',
    models: playback.session.models.map(modelName),
    sessions: new Set(playback.chapters.map((c) => c.sourceSessionId ?? playback.session.id)).size,
    from,
    to,
    fromDate,
    toDate,
    days,
    prompts: turns.length,
    corrections: turns.filter((x) => isPushback(x.prompt)).length,
    admissions: points.filter((p) => p.kinds.includes('admission')).length,
    chapters: playback.chapters.length,
    steps: t.beats,
    commands: t.commands,
    edits: t.edits,
    screenshots: t.screenshots,
    contextResets: playback.chapters.reduce((n, c) => n + c.beats.filter((b) => b.kind === 'compaction').length, 0),
    scope: playback.scope ? { fromChapter: playback.scope.fromChapter, toChapter: playback.scope.toChapter, of: playback.scope.of } : undefined,
  };
}

/**
 * Everything the person and the model said in scope, one message per block.
 * A quote in a post must be found in here, word for word.
 */
export function corpusOf(playback: Playback): string {
  const out: string[] = [];
  for (const c of playback.chapters) {
    for (const b of c.beats) {
      if ((b.kind === 'human' || b.kind === 'narration') && b.text?.trim()) out.push(b.text.trim());
    }
  }
  return out.join('\n\n');
}

/** Whitespace, quote style and Markdown emphasis do not count when matching a quote. */
export function normalise(s: string): string {
  return s
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|\s)\*(\S)|(\S)\*(?=\s|$|[.,;:!?])/g, '$1$2$3')
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}
