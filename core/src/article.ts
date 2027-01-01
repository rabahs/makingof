/**
 * The article view: a session rewritten as something you would read, not watch.
 *
 * The playback shows every step. That is the right shape for studying a
 * session and the wrong shape for understanding one. This module throws away
 * roughly nine tenths of the material and keeps the arc: what the problem was,
 * the handful of moments where the direction was set, and what came out.
 *
 * Nothing here is invented. The prose is the model's own words, selected; the
 * framing around it is derived from what measurably happened.
 */

import { firstLine } from './terminal.ts';
import type {
  Article,
  ArticleSection,
  Beat,
  BeatImage,
  Chapter,
  KeyCommand,
  Mode,
  PatchHunk,
  Structure,
  StructureFile,
  Playback,
  TeachingMoment,
} from './model.ts';
import type { StoryEngine } from './story/engine.ts';

/** How many milestones an article should have to stay readable. */
const TARGET_SECTIONS = 6;
const MIN_PARAGRAPH = 90;
const WORDS_PER_MINUTE = 220;

/** Recognise the kind of project from the files the work touched. */
/**
 * Weight matters more than count here. A session may write twenty throwaway
 * Python scripts while working on a game; one `.gd` file says more about what
 * the project is than all of them.
 */
const KINDS: Array<{ re: RegExp; label: string; weight: number }> = [
  { re: /\.(?:gd|tscn|tres|godot|tmx)$/, label: 'a game built in Godot', weight: 12 },
  { re: /\.(?:swift|xcodeproj|plist|pbxproj)$/, label: 'an iOS app', weight: 10 },
  { re: /\.(?:kt|gradle)$/, label: 'an Android app', weight: 10 },
  { re: /\.(?:tsx|jsx|vue|svelte)$/, label: 'a web app', weight: 8 },
  { re: /\.(?:rs)$/, label: 'a Rust project', weight: 6 },
  { re: /\.(?:go)$/, label: 'a Go project', weight: 6 },
  { re: /\.(?:java)$/, label: 'a Java project', weight: 5 },
  { re: /\.(?:ts|js|mjs)$/, label: 'a JavaScript project', weight: 3 },
  { re: /\.(?:py)$/, label: 'a Python project', weight: 2 },
  // Notes and plans are written in every kind of project; a session that
  // wrote mostly .md files is not thereby "a documentation project", and the
  // model repeated that label to a reader. Stay neutral.
  { re: /\.(?:md|mdx)$/, label: 'a project', weight: 1 },
];

/** Files written to a temporary directory are working notes, not the project. */
/** Also the assistant's own notes and plans under .claude: working memory, not the project. */
const SCRATCH = /(?:^|\/)(?:tmp|temp|scratchpad|\.cache|node_modules|build|dist|\.claude)(?:\/|$)/i;

function projectKind(files: string[]): string {
  const scores = new Map<string, number>();
  for (const f of files) {
    if (SCRATCH.test(f)) continue;
    for (const k of KINDS) {
      if (k.re.test(f)) {
        scores.set(k.label, (scores.get(k.label) ?? 0) + k.weight);
        break;
      }
    }
  }
  let best = '';
  let n = 0;
  for (const [label, c] of scores) {
    if (c > n) {
      best = label;
      n = c;
    }
  }
  return best || 'a software project';
}

/**
 * How much this chapter mattered to the story. Editing code, making a choice,
 * shipping, and getting something wrong are what a reader remembers; searching
 * and reading are how you get there, and belong in the summary line instead.
 */
function significance(c: Chapter, index: number, total: number): number {
  const s = c.summary;
  let score =
    s.edits * 3 +
    s.questionsAsked * 12 +
    s.screenshots * 2 +
    (c.phase === 'deliver' ? 5 : 0) +
    (c.struggle ? 4 : 0) +
    c.moments.length * 2;
  // The opening sets the problem and the ending states the result.
  if (index === 0) score += 20;
  if (index === total - 1) score += 8;
  // A long, considered reply is usually the model explaining its thinking.
  const said = c.beats.filter((b) => b.kind === 'narration').reduce((n, b) => n + (b.text?.length ?? 0), 0);
  score += Math.min(6, said / 600);
  // A chapter in which the model said nothing cannot explain itself, and a
  // milestone with no prose teaches nothing. Prefer the ones that talk.
  if (said === 0) score -= 8;
  return score;
}

/**
 * One paragraph: the model explaining its approach near the start of the
 * chapter. The conclusion is carried separately as the finding, so taking the
 * two longest paragraphs would only repeat it and lose the order of the
 * argument.
 */
function narrativeOf(chapter: Chapter, heading?: string, finding?: string): string[] {
  const paras: string[] = [];
  for (const b of chapter.beats) {
    if (b.kind !== 'narration' || !b.text) continue;
    for (const p of b.text.split(/\n\s*\n/)) {
      if (selfContained(p)) paras.push(p.trim());
    }
  }
  if (paras.length === 0) return [];

  const explains = (t: string) =>
    /\b(?:because|so that|rather than|instead of|the reason|which means|that is why|the problem|turns out|means that|the point)\b/i.test(t);

  // Two filters: a paragraph that only restates the heading says nothing, and
  // the closing statement is already shown on its own below.
  const findingKey = finding ? norm(finding).slice(0, 90) : '';
  const usable = paras.filter((p) => {
    if (heading && echoes(p, heading)) return false;
    if (findingKey && norm(p).slice(0, 90) === findingKey) return false;
    return true;
  });
  const pool = usable.length ? usable : paras;

  // Look in the opening third for a paragraph that reasons rather than reports.
  const early = pool.slice(0, Math.max(2, Math.ceil(pool.length / 3)));
  const chosen = early.find(explains) ?? early[0] ?? pool[0];
  return [clamp(tidy(chosen), 620)];
}

function norm(t: string): string {
  return tidy(t).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** True when a paragraph opens by saying what the heading already said. */
function echoes(paragraph: string, heading: string): boolean {
  const p = norm(paragraph);
  const h = norm(heading);
  if (!h || h.length < 12) return false;
  const head = p.slice(0, Math.max(h.length + 30, 90));
  if (head.includes(h)) return true;
  // Or shares most of its opening words with the heading.
  const hw = new Set(h.split(' ').filter((w) => w.length > 3));
  if (hw.size < 3) return false;
  const pw = head.split(' ').filter((w) => w.length > 3);
  const shared = pw.filter((w) => hw.has(w)).length;
  return shared / hw.size >= 0.7;
}

/** Trim to a sentence end near the limit, so an excerpt never stops mid-clause. */
function clamp(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  if (stop > max * 0.5) return cut.slice(0, stop + 1);
  const sp = cut.lastIndexOf(' ');
  return `${cut.slice(0, sp > 0 ? sp : max)}…`;
}

/**
 * Strip the markdown a terminal reader wants and an article reader does not:
 * file links, inline code, emphasis, tables, list markers.
 */
function tidy(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(?<!\w)\*([^*\n]+)\*(?!\w)/g, '$1')
    .replace(/^\s*\|.*\|\s*$/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+[.)]\s+/gm, '')
    .replace(/^#+\s*/gm, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, ' ')
    .trim();
}

/** A paragraph a stranger could read on its own, mid-article. */
function selfContained(raw: string): boolean {
  const t = raw.trim();
  if (t.length < MIN_PARAGRAPH) return false;
  if (/^[|>`#]/.test(t)) return false;
  if (/^\s*\d+[.)]\s/.test(t)) return false;      // a numbered list item
  if (/^\s*[-*+]\s/.test(t)) return false;         // a bullet
  if (/^(?:and|but|so|then|also|which|because)\b/i.test(t)) return false;
  if (/:\s*$/.test(t)) return false;                // a lead-in to code that follows
  if (/^(?:now|next|let me|i'll|first,? let)\b/i.test(t) && t.length < 200) return false;
  return true;
}

// "review" was here once; a request to review is a request, not a complaint.
const COMPLAINT = /\b(?:bug|broken|crash|fail(?:s|ed|ing)?|error|can'?t|cannot|doesn'?t|does not|not work|stuck|wrong|issue|problem|regress)\b/i;
const QUESTION = /^\s*(?:what|how|why|when|where|which|who|is |are |does |do |can you (?:check|tell|see)|could you (?:check|tell)|any )/i;
/** A session that starts from nothing but a description of what should exist. */
const BRIEF = /^\s*(?:please\s+)?(?:create|build|make|implement|write|port|design|generate|set ?up|scaffold|start|prototype)\b/i;

/**
 * Sessions do not all start the same way, and the opening sentence should not
 * pretend they do. A bug report, a question and a request each deserve their
 * own framing.
 */
function openingOf(trigger?: string): { opening: string; framing: string } {
  const t = (trigger ?? '').trim();
  if (!t) {
    return {
      opening: 'a continuation',
      framing: 'This picks up work already under way.',
    };
  }
  // Judge the opening by how it starts, not by every word in a long brief:
  // a game spec will mention "error" somewhere without being a bug report.
  const head = t.slice(0, 240);
  if (BRIEF.test(head)) {
    return {
      opening: 'a brief',
      framing: 'Nothing existed yet. It started with a description of what should, and everything below is the distance between the two.',
    };
  }
  if (COMPLAINT.test(head)) {
    return {
      opening: 'a complaint',
      framing: 'Nobody sat down to write new features. It started with something being wrong.',
    };
  }
  if (QUESTION.test(head)) {
    return {
      opening: 'a question',
      framing: 'Nothing was broken. Somebody wanted to know where things stood, and the only honest way to answer was to go and look.',
    };
  }
  return {
    opening: 'a request',
    framing: 'This began as a straightforward ask, and most of the work was in finding out what it really involved.',
  };
}

/** Openers that carry no information once the request becomes a heading. */
const ASK_PREFIX =
  /^(?:ok(?:ay)?[,.!]?\s*|sure[,.!]?\s*|please\s+|so\s+|now\s+|also[,]?\s+|then\s+|and\s+|can (?:you|u)\s+|could you\s+|would you\s+|i (?:want|need|would like) (?:you )?to\s+|let'?s\s+|just\s+)+/i;

/**
 * The best heading for a milestone is what was asked for, since that is what
 * the milestone is about. The model's first sentence is only a fallback: it
 * tends to be a reaction ("Two very different jobs here") rather than a name.
 */
function headingFor(chapter: Chapter): string {
  const fromAsk = chapter.prompt ? headingFromAsk(chapter.prompt) : '';
  if (fromAsk) return fromAsk;
  const fromTitle = headingFromTitle(chapter.title);
  // A title that is itself a garbled ask or a reaction is no better.
  const weak = fromTitle.length < 18 || fromTitle.split(' ').length < 4 || REACTIVE.test(fromTitle);
  if (!weak) return fromTitle;
  // Last resort: what measurably happened, which is at least a sentence.
  const fromBriefing = chapter.briefing?.did?.replace(/\.$/, '') ?? '';
  return headingFromWork(chapter) || (fromTitle.split(' ').length >= 3 ? fromTitle : fromBriefing) || fromTitle;
}

const REACTIVE =
  /^(?:ok|okay|sure|yes|no|done|good|great|fair|right|agreed|this|that|honest|short answer|good (?:question|catch|idea|call|point))\b/i;

function headingFromAsk(ask: string): string {
  let t = ask.replace(/\s+/g, ' ').trim();
  // First sentence or clause only.
  const m = t.match(/^(.{8,110}?)(?:[.!?](?:\s|$)|$)/);
  t = (m ? m[1] : t).trim();
  t = t.replace(ASK_PREFIX, '').trim();
  t = t.replace(/[?.!,;:]+$/, '');
  // Too short, too garbled, or a bare acknowledgement: let the title carry it.
  if (t.length < 12 || t.length > 90) return '';
  if (t.split(' ').length < 4) return '';
  if (/^(?:yes|no|ok|sure|done|thanks|go ahead|do (?:it|both|that|this)|ship|merge|push|commit)$/i.test(t)) return '';
  if (/^(?:this (?:sounds|looks|is) (?:good|great|fine|right)|that (?:works|sounds|is) (?:good|great|fine|right))/i.test(t)) return '';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * The project as it ended up: every file written, largest first, with paths
 * made relative to the common root so the tree reads as a tree.
 */
function buildStructure(chapters: Chapter[]): Structure | undefined {
  const byPath = new Map<string, { added: number; removed: number; beats: Beat[] }>();
  for (const chapter of chapters) {
    for (const beat of chapter.beats) {
      if (!beat.edit || SCRATCH.test(beat.edit.filePath)) continue;
      const entry = byPath.get(beat.edit.filePath) ?? { added: 0, removed: 0, beats: [] };
      entry.added += beat.edit.added;
      entry.removed += beat.edit.removed;
      entry.beats.push(beat);
      byPath.set(beat.edit.filePath, entry);
    }
  }
  if (byPath.size === 0) return undefined;

  const paths = [...byPath.keys()];
  const root = commonRoot(paths);
  const files: StructureFile[] = paths
    .map((path) => ({
      path: root ? path.slice(root.length).replace(/^\//, '') : path,
      added: byPath.get(path)!.added,
      removed: byPath.get(path)!.removed,
    }))
    .sort((a, b) => b.added + b.removed - (a.added + a.removed));

  // The most-written file is the one worth reading, and its biggest hunk is
  // the most of it we can show without becoming a listing.
  const [topPath] = [...byPath.entries()].sort(
    (a, b) => b[1].added + b[1].removed - (a[1].added + a[1].removed),
  )[0];
  const top = byPath.get(topPath)!;
  const hunk = top.beats
    .flatMap((b) => b.edit?.hunks ?? [])
    .slice()
    .sort((a, b) => b.lines.length - a.lines.length)[0];

  let highlight: Structure['highlight'];
  if (hunk) {
    const LINES = 34;
    const pureAddition = hunk.lines.every((l) => !l.startsWith('-'));
    // A brand-new file is source, not a diff; the markers only get in the way.
    const lines = hunk.lines.map((l) => (pureAddition ? l.replace(/^\+/, '') : l));
    highlight = {
      file: root ? topPath.slice(root.length).replace(/^\//, '') : topPath,
      lines: lines.slice(0, LINES),
      truncated: lines.length > LINES ? lines.length - LINES : undefined,
    };
  }

  return { files, highlight };
}

/** The deepest directory every path shares. */
function commonRoot(paths: string[]): string {
  if (paths.length === 0) return '';
  const split = paths.map((p) => p.split('/'));
  const first = split[0];
  let i = 0;
  while (i < first.length - 1 && split.every((p) => p[i] === first[i])) i++;
  return first.slice(0, i).join('/');
}

/** Every file the step changed, largest first, for a scope line. */
function codeFiles(chapter: Chapter): Array<{ file: string; added: number; removed: number }> {
  const byFile = new Map<string, { added: number; removed: number }>();
  for (const beat of chapter.beats) {
    if (!beat.edit || SCRATCH.test(beat.edit.filePath)) continue;
    const name = beat.edit.filePath.split('/').pop() ?? beat.edit.filePath;
    const cur = byFile.get(name) ?? { added: 0, removed: 0 };
    byFile.set(name, { added: cur.added + beat.edit.added, removed: cur.removed + beat.edit.removed });
  }
  return [...byFile.entries()]
    .map(([file, v]) => ({ file, ...v }))
    .sort((a, b) => b.added + b.removed - (a.added + a.removed));
}

/** When neither the ask nor the model's opening names the step, the files do. */
function headingFromWork(chapter: Chapter): string {
  const files = new Map<string, number>();
  for (const b of chapter.beats) {
    if (!b.edit) continue;
    if (SCRATCH.test(b.edit.filePath)) continue;
    const name = b.edit.filePath.split('/').pop() ?? '';
    files.set(name, (files.get(name) ?? 0) + b.edit.added + b.edit.removed);
  }
  const top = [...files.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  if (top.length === 0) return '';
  const verb = chapter.phase === 'verify' ? 'Checking' : chapter.phase === 'deliver' ? 'Shipping' : 'Changes to';
  return top.length === 1 ? `${verb} ${top[0]}` : `${verb} ${top[0]} and ${top[1]}`;
}

/** A section heading is a label. Cut at the first clause break that still says something. */
function headingFromTitle(title: string): string {
  for (const sep of [' — ', ': ']) {
    const i = title.indexOf(sep);
    if (i >= 22 && i <= 64) return title.slice(0, i).replace(/[.,;:]+$/, '');
  }
  return title.length > 64 ? clamp(title, 64).replace(/[.,;:]+$/, '') : title;
}

/**
 * The handful of commands that show *how* a step was done.
 *
 * A reader who wants to learn the technique needs to see the actual tool being
 * driven, not a summary of it. Prefer the commands that did something over the
 * ones that looked around, prefer variety of tool over ten greps, and always
 * keep a failure: the recovery is usually the instructive part.
 */
export function keyCommands(chapter: Chapter, max = 5): KeyCommand[] {
  const candidates: Array<{ beat: Beat; score: number; tool: string }> = [];
  const seenTool = new Set<string>();

  for (const beat of chapter.beats) {
    if (beat.kind !== 'command' && beat.kind !== 'error') continue;
    const command = displayCommand(beat.tool?.detail ?? '', beat.tool?.detailOmitted);
    if (!command) continue;

    const intent = beat.explain?.intent ?? 'other';
    const tool = toolWord(command);
    let score = 0;
    if (beat.kind === 'error') score += 5;
    if (['run', 'build', 'verify', 'change', 'ship'].includes(intent)) score += 3;
    if (beat.tool?.description) score += 1;
    if (!seenTool.has(tool)) score += 2;
    seenTool.add(tool);
    // A command with output taught the model something; show that.
    if (beat.tool?.resultPreview) score += 1;
    candidates.push({ beat, score, tool });
  }

  const order = new Map(candidates.map((c, i) => [c.beat.id, i]));
  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .sort((a, b) => (order.get(a.beat.id) ?? 0) - (order.get(b.beat.id) ?? 0))
    .map(({ beat }) => ({
      command: displayCommand(beat.tool?.detail ?? '', beat.tool?.detailOmitted),
      goal: beat.tool?.description,
      plain: beat.explain?.headline,
      output: clipLines(beat.tool?.resultPreview ?? '', 4, 320),
      failed: beat.kind === 'error' || undefined,
      took: beat.cast?.waitLabel?.replace(/^ran for /, ''),
      // The article animates exactly the commands it prints, on the same
      // timing the terminal replay uses.
      typeMs: beat.cast?.typeMs,
      waitMs: beat.cast?.waitMs,
    }));
}

/** What was asked of the web or a connected service, and the first line back. */
function lookupsOf(chapter: Chapter, max = 12): NonNullable<ArticleSection['lookups']> {
  // The same question to the same service, thirteen times, is one line with a
  // count; a reader called the repeated entries machine leftovers.
  const seen = new Map<string, { what: string; service: string; answer?: string; times: number }>();
  for (const b of chapter.beats) {
    if (b.kind !== 'lookup' || !b.lookup) continue;
    const key = `${b.lookup.service}|${b.lookup.what}`;
    const answer = lookupAnswer(b.tool?.resultPreview ?? '');
    const got = seen.get(key);
    if (got) {
      got.times++;
      if (!got.answer && answer) got.answer = answer;
    } else seen.set(key, { what: b.lookup.what, service: b.lookup.service, answer, times: 1 });
  }
  return [...seen.values()].slice(0, max).map((l) => ({
    what: l.times > 1 ? `${l.what} (${l.times} times)` : l.what,
    service: l.service,
    answer: l.answer,
  }));
}

/**
 * The first readable line of what a lookup returned. A connected service
 * usually answers in JSON; the message inside it is for people, the rest is
 * not, so the message is kept and a blob with no message is left out.
 */
function lookupAnswer(preview: string): string | undefined {
  const text = preview.trim();
  if (!text) return undefined;
  // A harness error about the size of the result is not an answer.
  if (/^Error: result \(|exceeds maximum allowed tokens|^<tool_use_error>/i.test(text)) return undefined;
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const j = JSON.parse(text) as unknown;
      const o = Array.isArray(j) ? j[0] : j;
      if (o && typeof o === 'object') {
        for (const k of ['message', 'summary', 'result', 'error', 'title', 'text']) {
          const v = (o as Record<string, unknown>)[k];
          if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 160);
        }
      }
    } catch {
      /* truncated JSON: nothing readable to show */
    }
    return undefined;
  }
  return firstLine(text).slice(0, 160) || undefined;
}

/**
 * What to print for a command.
 *
 * Only the first line was shown before, which is wrong for this material: a
 * lot of the real work is `cd somewhere && python3 - <<'EOF'` followed by the
 * script that matters, so the reader saw `cd` and learned nothing. Keep the
 * few lines we have, and drop a command that is nothing but a directory
 * change, which teaches even less.
 */
function displayCommand(detail: string, omitted?: number): string {
  const lines = (detail ?? '').split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  if (lines.length === 0) return '';
  if (lines.length === 1 && /^cd\s+\S+$/.test(lines[0].trim())) return '';

  const kept: string[] = [];
  let budget = 420;
  for (const line of lines.slice(0, 6)) {
    const room = Math.max(0, budget);
    if (room === 0) break;
    kept.push(line.length > room ? `${line.slice(0, room)}…` : line);
    budget -= line.length + 1;
  }
  const hiddenHere = Math.max(0, lines.length - kept.length);
  // `omitted` counts what the parser dropped before we ever saw it; add what
  // this excerpt drops too, so the number a reader sees is the real one.
  const hidden = hiddenHere + (omitted ?? 0);
  if (hidden > 0) return `${kept.join('\n')}\n… ${hidden} more line${hidden === 1 ? '' : 's'}`;
  return budget < 0 ? `${kept.join('\n')}\n…` : kept.join('\n');
}

/** The program being run, for variety scoring: `git log …` -> `git`. */
function toolWord(command: string): string {
  const firstLineOf = command.split('\n')[0];
  const bare = firstLineOf
    .replace(/^cd\s+\S+\s*(?:&&|;)\s*/, '')
    .replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, '')
    .trim();
  const first = bare.split(/\s+/)[0] ?? '';
  const name = first.split('/').pop() ?? first;
  return /^git$/.test(name) ? `git ${bare.split(/\s+/)[1] ?? ''}` : name;
}

/** Keep an output preview short enough to read inside an article. */
/**
 * Keep the head and the tail. A test run or a scan says what it found on its
 * last line, and showing only the first four lines hid exactly the verdict a
 * reader needed to trust the claim above it.
 */
function clipLines(text: string, maxLines: number, maxChars: number): string {
  const all = text.split('\n');
  let lines = all;
  if (all.length > maxLines) {
    const tail = Math.min(2, maxLines - 1);
    const head = maxLines - tail;
    lines = [...all.slice(0, head), `… ${all.length - head - tail} more lines …`, ...all.slice(all.length - tail)];
  }
  const joined = lines.join('\n');
  return joined.length > maxChars ? `${joined.slice(0, maxChars)}…` : joined;
}

/**
 * The code change worth showing.
 *
 * This used to pick the largest edit *under sixty lines*, on the theory that a
 * reader will not scroll a wall of diff. That hid the work: a milestone that
 * wrote a 610-line game script showed a small sound-effects helper instead,
 * and a 96-line decoder showed nothing at all. Pick the file the step is
 * really about — the one with the most lines changed — and truncate the
 * excerpt rather than the choice.
 */
function centrepiece(chapter: Chapter): ArticleSection['change'] {
  const byFile = new Map<string, { added: number; removed: number; beats: Beat[] }>();
  for (const beat of chapter.beats) {
    if (!beat.edit) continue;
    if (SCRATCH.test(beat.edit.filePath)) continue;
    const entry = byFile.get(beat.edit.filePath) ?? { added: 0, removed: 0, beats: [] };
    entry.added += beat.edit.added;
    entry.removed += beat.edit.removed;
    entry.beats.push(beat);
    byFile.set(beat.edit.filePath, entry);
  }
  if (byFile.size === 0) return undefined;

  const [filePath, entry] = [...byFile.entries()].sort(
    (a, b) => b[1].added + b[1].removed - (a[1].added + a[1].removed),
  )[0];

  // Within that file, the biggest single hunk shows the most in the least room.
  const hunks = entry.beats.flatMap((b) => b.edit?.hunks ?? []);
  const hunk = hunks.slice().sort((a, b) => b.lines.length - a.lines.length)[0];
  const LINES = 22;

  return {
    filePath,
    added: entry.added,
    removed: entry.removed,
    hunk: hunk ? { ...hunk, lines: hunk.lines.slice(0, LINES) } : undefined,
    hunkTruncated: hunk && hunk.lines.length > LINES ? hunk.lines.length - LINES : undefined,
    edits: entry.beats.length,
  };
}

function firstImage(chapter: Chapter): Beat['image'] {
  return chapter.beats.find((b) => b.kind === 'screenshot' && b.image?.data)?.image;
}

const PHASE_WORK: Record<string, string> = {
  // Not "the code": a naming session or a plan has none, and the word
  // confused a reader. Reading and looking things up is true of both.
  investigate: 'reading and looking things up',
  implement: 'making changes',
  verify: 'checking that it worked',
  deliver: 'building and releasing',
  discuss: 'working out what to do',
};

/** One line standing in for the steps a reader is not being shown. */
function bridgeFor(skipped: Chapter[]): string | undefined {
  if (skipped.length === 0) return undefined;
  const counts = new Map<string, number>();
  let edits = 0;
  let checks = 0;
  for (const c of skipped) {
    counts.set(c.phase, (counts.get(c.phase) ?? 0) + 1);
    edits += c.summary.edits;
    checks += c.summary.screenshots + (c.phase === 'verify' ? 1 : 0);
  }
  let dominant = 'investigate';
  let n = 0;
  for (const [p, c] of counts) {
    if (c > n) {
      dominant = p;
      n = c;
    }
  }
  const steps = skipped.length === 1 ? 'One step' : `${skipped.length} steps`;
  const detail: string[] = [];
  if (edits) detail.push(`${edits} more ${edits === 1 ? 'edit' : 'edits'}`);
  if (checks) detail.push(`${checks} more ${checks === 1 ? 'check' : 'checks'}`);
  const tail = detail.length ? ` — ${detail.join(' and ')}` : '';
  return `${steps} of ${PHASE_WORK[dominant] ?? 'work'} in between${tail}.`;
}

/**
 * Count only what the page actually shows.
 *
 * This has to run after any engine has rewritten the article, not during
 * assembly: an engine replaces the heuristic narrative with its own summary,
 * so counting at build time measures text the reader never sees. Doing that
 * put "5 min read" on a piece of barely 600 words.
 */
export function countWords(article: Omit<Article, 'readingMinutes'>): number {
  let n = 0;
  const add = (s?: string) => {
    if (s) n += s.trim().split(/\s+/).filter(Boolean).length;
  };
  add(article.standfirst);
  add(article.context.situation ?? article.context.framing);
  add(article.context.trigger);
  for (const s of article.sections) {
    add(s.heading);
    add(s.ask);
    add(s.bridge);
    // Whichever body the viewer renders, and never both.
    if (s.aiSummary) {
      add(s.aiSummary);
      add(s.quote ?? s.narrative[0]);
    } else {
      for (const p of s.narrative) add(p);
      add(s.finding);
    }
    add(s.whyItMattered);
    if (!s.whyItMattered) for (const m of s.moments) add(m.lesson);
  }
  add(article.outcome.closing);
  for (const d of article.decisions) {
    add(d.oneLine ?? d.question);
    add(d.consequence);
  }
  if (article.lessons?.length) {
    for (const l of article.lessons) {
      add(l.lesson);
      add(l.withoutIt);
    }
  } else {
    for (const t of article.takeaways) add(t.lesson);
  }
  return n;
}

/** Reading time from what the page shows, recomputed after any rewrite. */
export function readingMinutes(article: Omit<Article, 'readingMinutes'>): number {
  return Math.max(1, Math.round(countWords(article) / WORDS_PER_MINUTE));
}

function spanText(startedAt: string, endedAt: string): string {
  const a = new Date(startedAt);
  const b = new Date(endedAt);
  const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  const days = Math.max(1, Math.round((b.getTime() - a.getTime()) / 86400000));
  if (days <= 1) return `on ${fmt(a)}`;
  return `over ${days} days, ${fmt(a)} to ${fmt(b)}`;
}

/** The last thing said that is a statement, not a colon-ended lead-in to code. */
function findingOf(chapter: Chapter): string | undefined {
  const paras: string[] = [];
  for (const b of chapter.beats) {
    if (b.kind !== 'narration' || !b.text) continue;
    for (const p of b.text.split(/\n\s*\n/)) {
      const t = tidy(p);
      if (t.length >= 40 && !t.endsWith(':')) paras.push(t);
    }
  }
  // The last thing said is a result only if it is not still doing something
  // or asking the person a question; those read wrongly under "what was true
  // afterwards".
  const settled = paras.filter((p) => !/\?\s*$/.test(p) && !MID_FLOW.test(p));
  const last = settled[settled.length - 1];
  return last ? clamp(last, 420) : undefined;
}

/** A sentence that gives a reason, as opposed to one that reports a step. */
const EXPLAINS =
  /\b(?:because|so that|rather than|instead of|the reason|which means|that is why|the point|safer|cheaper|faster|first, since|before .{3,40} because)\b/i;
/**
 * The approach, offline: the assistant's own explaining sentences, one per
 * chapter at most, in order. Nothing is written; a paragraph is kept only if
 * it gives a reason, and the first sentence becomes the step.
 */
export function approachOf(chapters: Chapter[], max = 6): NonNullable<Article['approach']> {
  const out: NonNullable<Article['approach']> = [];
  for (const c of chapters) {
    let picked: { step: string; why: string } | undefined;
    for (const b of c.beats) {
      if (b.kind !== 'narration' || !b.text) continue;
      for (const para of b.text.split(/\n\s*\n/).map(tidy)) {
        if (para.length < 60 || !EXPLAINS.test(para)) continue;
        // The explaining sentence is the reason; the one before it is usually
        // the step it explains. Both are the assistant's own words.
        const sentences = para.split(/(?<=[.!?])\s+(?=[A-Z"“(])/).map((x) => x.trim()).filter(Boolean);
        const i = sentences.findIndex((x) => EXPLAINS.test(x));
        if (i < 0) continue;
        const step = (i > 0 ? sentences[i - 1] : sentences[i]).replace(/[.!?]$/, '');
        const why = i > 0 ? sentences.slice(i, i + 2).join(' ') : sentences.slice(i + 1, i + 3).join(' ');
        if (step.length < 15 || step.length > 220) continue;
        // A one-sentence paragraph has nothing to explain with; skip rather than
        // print the same sentence twice.
        if (!why || why.replace(/[.!?]$/, '') === step) continue;
        picked = { step: clamp(step, 160), why: clamp(why, 420) };
        break;
      }
      if (picked) break;
    }
    if (!picked || !picked.why) continue;
    out.push(picked);
    if (out.length >= max) break;
  }
  return out;
}

/** What common tools are for, in a sentence a non-programmer can use. */
const TOOL_MEANINGS: Record<string, string> = {
  git: 'the program that records every change to the project as a history that can be compared and undone',
  npm: 'the installer and runner for the project\'s building blocks and scripts',
  npx: 'runs a project tool without installing it first',
  node: 'runs the project\'s code outside a browser',
  python3: 'runs small programs, here mostly throwaway ones written to answer a question',
  python: 'runs small programs, here mostly throwaway ones written to answer a question',
  pytest: 'runs the project\'s tests, the checks that say whether the code still does what it should',
  vitest: 'runs the project\'s tests, the checks that say whether the code still does what it should',
  jest: 'runs the project\'s tests, the checks that say whether the code still does what it should',
  tsc: 'checks the code for type mistakes before it is ever run',
  grep: 'searches every file for a word or pattern',
  rg: 'searches every file for a word or pattern',
  find: 'lists files by name or age across the whole project',
  curl: 'fetches a web address from the command line, to see exactly what a server answers',
  docker: 'runs the program inside a sealed, reproducible box so it behaves the same everywhere',
  gcloud: 'controls the project\'s Google Cloud account from the command line',
  gh: 'talks to GitHub, where the code is kept and shared',
  ffmpeg: 'converts and assembles video and audio',
  ffprobe: 'reads the facts about a video or audio file',
  gitleaks: 'scans the code and its history for passwords and keys that should not be there',
  ruff: 'checks Python code for mistakes and style problems',
  eslint: 'checks JavaScript code for mistakes and style problems',
  make: 'runs the project\'s named build steps',
  cargo: 'builds and tests a Rust project',
  go: 'builds and tests a Go project',
  godot: 'the game engine the project is built in',
  xcodebuild: 'builds the iOS or Mac app from the command line',
  gradle: 'builds the Android app',
  'git commit': 'records a named snapshot of the changes into the project\'s history',
  'git push': 'sends the recorded changes to the shared copy on GitHub',
  'git log': 'reads the project\'s history of changes',
  'git diff': 'shows exactly what changed, line by line',
  'git status': 'lists what has changed and not yet been recorded',
};

/**
 * The tools used, offline: the commands' first words, counted, and explained
 * from a small dictionary of what each is for. A tool the dictionary does not
 * know is left out rather than guessed at.
 */
function toolsOf(chapters: Chapter[], max = 8): NonNullable<Article['tools']> {
  const counts = new Map<string, number>();
  for (const c of chapters) {
    for (const b of c.beats) {
      if ((b.kind !== 'command' && b.kind !== 'error') || !b.tool?.detail) continue;
      const word = toolWord(b.tool.detail).trim();
      if (!word) continue;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
  }
  const lookups = chapters.flatMap((c) => c.beats).filter((b) => b.kind === 'lookup' && b.lookup);
  const out: NonNullable<Article['tools']> = [];
  for (const [word, n] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    const meaning = TOOL_MEANINGS[word] ?? TOOL_MEANINGS[word.split(' ')[0]];
    if (!meaning) continue;
    out.push({ name: word, what: meaning, why: n > 1 ? `Reached for ${n} times.` : '' });
    if (out.length >= max) break;
  }
  if (lookups.length) {
    const services = [...new Set(lookups.map((b) => b.lookup!.service))];
    out.push({
      name: services.length === 1 && services[0] === 'the web' ? 'Web search' : 'Connected services',
      what: services.length === 1 && services[0] === 'the web'
        ? 'looking things up on the web rather than guessing'
        : `asking ${services.filter((s) => s !== 'the web').join(', ')}${services.includes('the web') ? ' and the web' : ''} directly for facts`,
      why: lookups.length > 1 ? `Reached for ${lookups.length} times.` : '',
    });
  }
  return out;
}

/** Labels a permission check offers: go, or not yet. Nothing a reader learns a choice from. */
const GO_NO_GO =
  /^(?:yes|no|ok|okay|go(?: ahead)?|proceed|not (?:yet|now)|later|hold|wait|stop(?: here)?|skip|cancel|leave it|drop it|neither(?: yet)?|don'?t|do not|commit|push|deploy|ship|merge|rebuild|release|run|draft|only|both|all)\b/i;
// "Commit and deploy X?" and "Should X be committed, pushed and deployed?" are the same question.
const ASKS_PERMISSION =
  /^(?:commit|push|deploy|ship|merge|release|rebuild|run|re-?run|retry|apply|install)\b|\b(?:be|get|is|are) (?:committed|pushed|deployed|shipped|merged|released)\b|\bcommit(?:ted)?,? (?:and )?push/i;

/**
 * A question whose every answer is a form of "go" or "not yet", or that asks
 * leave to commit, push or deploy, is a permission check, not a decision.
 */
export function isRoutineConfirmation(d: { question: string; options: string[] }): boolean {
  const opts = d.options.map((o) => o.replace(/\s*\((?:recommended|default)\)\s*$/i, '').trim()).filter(Boolean);
  if (ASKS_PERMISSION.test(d.question.trim())) return true;
  return opts.length > 0 && opts.every((o) => GO_NO_GO.test(o));
}

/** At most `max` items, keeping the first and last and spreading the rest. */
function spread<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.round((i * (items.length - 1)) / (max - 1))]);
  return [...new Set(out)];
}

const RECOVERY_WORD = { succeeded: 'then succeeded', 'moved-on': 'moved on without fixing it', unresolved: 'left unresolved' } as const;

/**
 * The first two things the assistant said. That is where it usually states
 * what the project is, which nothing else in the digest records, and a reader
 * who has never heard of it needs that sentence before any other.
 */
function firstWordsOf(chapter: Chapter | undefined): string | undefined {
  if (!chapter) return undefined;
  const paras: string[] = [];
  for (const b of chapter.beats) {
    if (b.kind !== 'narration' || !b.text) continue;
    for (const p of b.text.split(/\n\s*\n/)) {
      const t = tidy(p);
      if (t.length >= 40) paras.push(t);
      if (paras.length >= 2) break;
    }
    if (paras.length >= 2) break;
  }
  return paras.length ? clamp(paras.join(' '), 700) : undefined;
}

/** Sentences still in the middle of doing something. */
const MID_FLOW = /\b(?:let me|i'll|i will|now i|next,? i|i'm going to|going to|starting on)\b/i;

/** Statements that read as a conclusion rather than a passing observation. */
const CONCLUSIVE =
  /\b(?:done|shipped|live|released|approved|fixed|resolved|works|working|complete[d]?|in review|ready for sale|all (?:green|pass)|passes|now (?:on|out|live)|everything (?:is|genuinely))\b/i;
/** Asides about the mechanics of the session itself, which end nothing. */
const ASIDE = /\b(?:aren'?t mine|my last commit|timestamps?|vs \d|two minutes after|i didn'?t (?:touch|write))\b/i;

/**
 * The last thing said is often a technical aside, not a conclusion. Look back
 * through the final chapters for a statement that actually closes the story.
 */
function closingLine(chapters: Chapter[]): string | undefined {
  const tail = chapters.slice(-6).reverse();
  const candidates = tail
    .map((c) => c.outcome)
    .filter((t): t is string => !!t && t.length > 40)
    // A line ending in a colon introduces something that was stripped out.
    .map((t) => tidy(t))
    .filter((t) => !t.endsWith(':'));
  const good = candidates.find((t) => CONCLUSIVE.test(t) && !ASIDE.test(t));
  const fallback = candidates.find((t) => !ASIDE.test(t));
  const chosen = good ?? fallback;
  return chosen ? clamp(chosen, 480) : undefined;
}

/**
 * A week-long build earns more milestones than an afternoon's fix, but a
 * reader's patience does not scale with the transcript.
 */
export function milestoneTarget(chapterCount: number): number {
  // Eight at most: a reader asked for the overview, and ten moments on a
  // seven-day session read as a log again.
  return Math.min(8, Math.max(TARGET_SECTIONS, Math.round(chapterCount / 12)));
}

/** One line per chapter: enough for a model to rank them, small enough to send all. */
export function chapterOneLiner(c: Chapter): string {
  const s = c.summary;
  const ask = c.prompt ? clamp(c.prompt.replace(/\s+/g, ' ').trim(), 110) : '(no new instruction)';
  const facts = [
    s.edits ? `${s.edits} edits` : '',
    s.screenshots ? `${s.screenshots} screenshots` : '',
    s.questionsAsked ? 'asked the person to decide' : '',
    s.errors ? `${s.errors} failures` : '',
    c.struggle ? 'retried' : '',
  ].filter(Boolean).join(', ');
  const outcome = c.outcome ? clamp(tidy(c.outcome), 120) : '';
  return `#${c.index} [${c.phase}] asked: "${ask}" | ${facts || 'talk only'}${outcome ? ` | ended: "${outcome}"` : ''}`;
}

/** The heuristic choice of milestones: chapter indices, in order. */
export function pickMilestones(chapters: Chapter[]): number[] {
  const target = milestoneTarget(chapters.length);
  return chapters
    .map((c, i) => ({ i, score: significance(c, i, chapters.length) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(target, chapters.length))
    .sort((a, b) => a.i - b.i)
    .map((x) => x.i);
}

export interface ArticleOptions {
  /** Chapter indices to use as milestones, when something other than the heuristic chose. */
  picks?: number[];
  pickReasons?: Record<number, string>;
}

/** Turn a finished playback into something you would read on a train. */
export function buildArticle(playback: Playback, opts: ArticleOptions = {}): Article {
  const { chapters, session, synopsis } = playback;

  const chosen = (opts.picks?.length ? opts.picks : pickMilestones(chapters))
    .filter((i) => i >= 0 && i < chapters.length)
    .sort((a, b) => a - b);
  const scored = [...new Set(chosen)].map((i) => ({ c: chapters[i], i }));

  const rawTrigger = chapters.find((c) => c.prompt)?.prompt;
  const trigger = rawTrigger ? clamp(rawTrigger.replace(/\s+/g, ' ').trim(), 340) : undefined;
  const { opening, framing } = openingOf(rawTrigger);

  const sections: ArticleSection[] = scored.map((pick, n) => {
    const heading =
      n === 0 && pick.i === 0 && opening === 'a brief'
        ? 'Starting from the description'
        : headingFor(pick.c);
    const prevIndex = n === 0 ? -1 : scored[n - 1].i;
    const skipped = chapters.slice(prevIndex + 1, pick.i);
    const finding = findingOf(pick.c);
    let narrative = narrativeOf(pick.c, heading, pick.c.outcome);
    // A chapter where the model only acted, never spoke, still has to say
    // something: the briefing is derived from what measurably happened, so it
    // is honest to use and marked as such by its own plain wording.
    if (narrative.length === 0 && !finding) {
      narrative = [`${pick.c.briefing.did} ${pick.c.briefing.why}`.trim()].filter(Boolean);
    }
    return {
      number: n + 1,
      heading,
      chapterIndex: pick.c.index,
      phase: pick.c.phase,
      ask:
        pick.c.prompt && pick.c.prompt !== rawTrigger
          ? clamp(pick.c.prompt.replace(/\s+/g, ' ').trim(), 280)
          : undefined,
      narrative,
      finding,
      change: centrepiece(pick.c),
      image: firstImage(pick.c),
      moments: pick.c.moments.slice(0, 1),
      bridge: bridgeFor(skipped),
      pickReason: opts.pickReasons?.[pick.i],
      failures: (pick.c.recoveries ?? []).slice(0, 6).map(
        (r) => `${r.what.slice(0, 100)} → ${r.failureText.slice(0, 100)} → ${RECOVERY_WORD[r.outcome]}`,
      ),
      // Everything the model said, short lines included: the digest is
      // truncated later, and a brief "let me check X first" is context.
      keyCommands: keyCommands(pick.c),
      allCommands: keyCommands(pick.c, 24),
      lookups: lookupsOf(pick.c),
      allNarration: pick.c.beats
        .filter((b) => b.kind === 'narration' && b.text)
        .map((b) => tidy(b.text as string))
        .filter(Boolean),
      codeFiles: codeFiles(pick.c),
      filesChanged: [...new Set(
        pick.c.beats
          .filter((b) => b.edit && !SCRATCH.test(b.edit.filePath))
          .map((b) => `${b.edit!.filePath.split('/').pop()} (+${b.edit!.added} -${b.edit!.removed})`),
      )],
    };
  });

  // Decisions the model handed back rather than making alone. A permission
  // check before a commit or a deploy is not one of those: on one seven-day
  // session there were forty of them, all the same, and a reader called the
  // list repetitive. They are counted and said in one line instead.
  const allDecisions = chapters
    .flatMap((c) => c.beats)
    .filter((b) => b.kind === 'question' && b.question)
    .map((b) => ({
      question: b.question!.question,
      chosen: b.question!.chosen,
      options: b.question!.options.map((o) => o.label),
    }));
  const substantive = allDecisions.filter((d) => !isRoutineConfirmation(d));
  const routineDecisions = allDecisions.length - substantive.length;
  const decisions = spread(substantive, 6);

  // Habits, deduplicated across the session and strongest first.
  const seen = new Set<string>();
  const takeaways: TeachingMoment[] = [];
  for (const c of chapters) {
    for (const m of c.moments) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      takeaways.push({ id: m.id, label: m.label, lesson: m.lesson });
    }
  }

  const SHIP_VERB = /\b(?:publish|upload|release|push|submit|ship|deploy|promote|tag)\b/i;
  const NOT_SHIP = /\b(?:dry.?run|error|check|validat|verify|test the|inspect|get the|read|list)\b/i;
  const shipped = chapters
    .flatMap((c) => c.beats)
    .filter((b) => b.explain?.intent === 'ship' && b.kind !== 'error')
    .map((b) => b.tool?.description ?? '')
    .filter((d) => d && SHIP_VERB.test(d) && !NOT_SHIP.test(d));

  // Only the project's own files count. A naming session that wrote a 37-line
  // memory note under .claude is not "37 lines of code changed"; a reader took
  // that figure as a contradiction of everything above it.
  const projectEdits = chapters.flatMap((c) => c.beats).filter((b) => b.edit && !SCRATCH.test(b.edit.filePath));
  const linesChanged = projectEdits.reduce((n, b) => n + (b.edit!.added ?? 0) + (b.edit!.removed ?? 0), 0);
  const projectFiles = [...new Set(projectEdits.map((b) => b.edit!.filePath))];

  // Edited files are the strongest signal, but a session can spend its time in
  // build tooling while the project itself is something else entirely. What it
  // read is the tie-breaker.
  const readFiles = chapters
    .flatMap((c) => c.beats)
    .flatMap((b) => b.files ?? []);
  const kind = projectKind([...synopsis.filesTouched, ...readFiles]);


  const stakes = [
    `${synopsis.totals.chapters} exchanges`,
    `${projectFiles.length} ${projectFiles.length === 1 ? 'file' : 'files'} changed`,
    `${linesChanged} ${linesChanged === 1 ? 'line' : 'lines'} of code`,
  ].join(', ');

  const closing = closingLine(chapters);
  let closingImage: BeatImage | undefined;
  for (let i = chapters.length - 1; i >= 0 && !closingImage; i--) {
    for (let j = chapters[i].beats.length - 1; j >= 0; j--) {
      const b = chapters[i].beats[j];
      if (b.kind === 'screenshot' && b.image?.data) {
        closingImage = b.image;
        break;
      }
    }
  }

  const ended = shipped.length
    ? 'a change that shipped'
    : linesChanged > 0
      ? 'a working change'
      : 'an answer worth trusting';
  const lead =
    opening === 'a question'
      ? `A question about ${kind}, and what it took to answer it honestly`
      : opening === 'a complaint'
        ? `A problem in ${kind}, followed from the first report to ${ended}`
        : opening === 'a brief'
          ? `${kind.charAt(0).toUpperCase()}${kind.slice(1)} that began as a description, followed from the blank folder to ${ended}`
          : `A piece of work on ${kind}, followed from the ask to ${ended}`;
  const standfirst =
    sections.length === 1
      ? `${lead}, told through the one moment that decided it.`
      : `${lead}, told through the ${sections.length} moments that decided it.`;

  const base: Omit<Article, 'readingMinutes'> = {
    title: session.title,
    standfirst,
    context: {
      project: session.projectName,
      kind,
      trigger,
      opening,
      framing,
      span: spanText(session.startedAt, session.endedAt),
      stakes,
      firstWords: firstWordsOf(chapters[0]),
      lastAsk: [...chapters].reverse().find((c) => c.prompt)?.prompt?.replace(/\s+/g, ' ').trim().slice(0, 300),
      lastOutcome: [...chapters].reverse().find((c) => c.outcome)?.outcome?.replace(/\s+/g, ' ').trim().slice(0, 300),
    },
    sections,
    decisions: [...new Map(decisions.map((d) => [d.question, d])).values()],
    outcome: {
      filesChanged: projectFiles.length,
      linesChanged,
      // A session that builds a project with `cat > file <<EOF` changes far
      // more than the editor counts show. Say so rather than print a number
      // that contradicts the story above it.
      shellWrites: chapters.reduce(
        (n, c) => n + c.beats.filter((b) => b.kind === 'command' && /^Wrote a new file/.test(b.explain?.headline ?? '')).length,
        0,
      ),
      shipped: [...new Set(shipped)].slice(0, 6),
      closing,
    },
    takeaways: takeaways.slice(0, 6),
    totalChapters: chapters.length,
    structure: buildStructure(chapters),
    closingImage,
    recoveries: synopsis.recoveries,
    routineDecisions: routineDecisions || undefined,
    // The offline approach read as a jumble of fragments to a reader, and the
    // prose is written the moment a page is opened, so the offline page shows
    // no approach rather than a bad one. The selector stays for the engine's
    // digest and for tests.
    approach: undefined,
    tools: toolsOf(chapters),
    sources: [{ id: session.id, title: session.title, startedAt: session.startedAt }],
    engine: 'heuristic',
    session,
    redactionMode: playback.redactionMode,
    redactionCount: playback.redactions.reduce((n, r) => n + r.count, 0),
    generatedAt: new Date().toISOString(),
  };

  return { ...base, readingMinutes: readingMinutes(base) };
}

export interface ComposeOptions {
  /** Where the sessions came from; more than one for a series. */
  sources?: Article['sources'];
  log?: (line: string) => void;
  /** Called as the work moves from choosing milestones to writing them. */
  onPhase?: (phase: 'choosing' | 'writing') => void;
  /** Who it is written for; recorded on the article unless it is the overview. */
  mode?: Mode;
}

/**
 * Choose the milestones and write the prose, with an engine that may refuse
 * or fail at either step. Every failure falls back to the heuristic result,
 * so composing never throws because a model was down; what happened is said
 * through `log`. Pure: nothing here touches a file.
 */
export async function composeArticle(
  playback: Playback,
  engine: StoryEngine,
  opts: ComposeOptions = {},
): Promise<{ article: Article; picks?: number[] }> {
  const log = opts.log ?? (() => {});
  let picks: number[] | undefined;
  let pickReasons: Record<number, string> | undefined;

  if (engine.name !== 'heuristic' && playback.chapters.length > milestoneTarget(playback.chapters.length)) {
    opts.onPhase?.('choosing');
    const target = milestoneTarget(playback.chapters.length);
    log(`Choosing ${target} milestones from ${playback.chapters.length} exchanges…`);
    try {
      const chosen = await engine.chooseMilestones?.(
        playback.chapters,
        playback.chapters.map(chapterOneLiner),
        target,
        'software project',
      );
      if (chosen) {
        picks = chosen.picks;
        pickReasons = chosen.reasons;
      } else {
        log('  keeping the heuristic choice');
      }
    } catch (err) {
      log(`  ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let article = buildArticle(playback, { picks, pickReasons });
  if (opts.sources?.length) article = { ...article, sources: opts.sources };
  // Only a page for someone other than the default reader says so, which keeps
  // every overview page byte for byte what it was before modes.
  if (opts.mode && opts.mode !== 'overview') article = { mode: opts.mode, ...article };
  if (playback.scope) article = { ...article, scope: playback.scope };

  if (engine.name !== 'heuristic') {
    opts.onPhase?.('writing');
    log(`Writing ${article.sections.length} milestones…`);
    try {
      article = await engine.enrichArticle(article);
    } catch (err) {
      log(`engine failed, keeping heuristic text: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return { article, picks };
}
