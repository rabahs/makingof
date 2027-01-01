/**
 * The teaching layer.
 *
 * The point of watching a session is not to learn the commands. It is to see
 * the moves: look before you change, reproduce before you fix, check your own
 * claim, ask rather than assume. Those habits are visible in the *shape* of
 * what happened, so they can be detected without a model, and stated in a
 * sentence someone who has never written code can use.
 */

import type { Beat, Briefing, Chapter, TeachingMoment } from './model.ts';

interface Rule {
  id: string;
  label: string;
  lesson: string;
  /** Lower shows first when a chapter earns several callouts. */
  rank: number;
  /** Return the beat to anchor to, or undefined if the habit is not present. */
  detect: (beats: Beat[]) => Beat | undefined;
}

const isLook = (b: Beat) => b.kind === 'read' || b.explain?.intent === 'search' || b.explain?.intent === 'read';
const isChange = (b: Beat) => b.kind === 'edit' || b.kind === 'write';
const isCheck = (b: Beat) =>
  b.kind === 'screenshot' || b.explain?.intent === 'verify' || b.explain?.intent === 'run';

/** Phrases people use when they change their mind in the face of evidence. */
const CONCEDES =
  /\b(?:you'?re right|i was wrong|my mistake|good catch|i got that wrong|that'?s a real (?:bug|flaw)|fair (?:challenge|point)|i'?d take it)\b/i;

const RULES: Rule[] = [
  {
    id: 'look-first',
    rank: 1,
    label: 'Looked before changing',
    lesson:
      'It read the existing code before editing any of it. Changing something you have not read is how you break two things while fixing one.',
    detect: (beats) => {
      const firstChange = beats.findIndex(isChange);
      if (firstChange < 1) return undefined;
      const looks = beats.slice(0, firstChange).filter(isLook);
      return looks.length >= 3 ? looks[0] : undefined;
    },
  },
  {
    id: 'reproduce-first',
    rank: 2,
    label: 'Saw the problem before fixing it',
    lesson:
      'It ran the thing and watched it fail before touching the code. A fix you cannot see working is a guess.',
    detect: (beats) => {
      const firstChange = beats.findIndex(isChange);
      if (firstChange < 1) return undefined;
      return beats.slice(0, firstChange).find((b) => b.kind === 'screenshot' || b.explain?.intent === 'verify');
    },
  },
  {
    id: 'check-after',
    rank: 2,
    label: 'Checked its own work',
    lesson:
      'After changing the code it went back and confirmed the change actually did what it claimed. Saying "done" is not evidence.',
    detect: (beats) => {
      const lastChange = beats.map(isChange).lastIndexOf(true);
      if (lastChange < 0) return undefined;
      return beats.slice(lastChange + 1).find(isCheck);
    },
  },
  {
    id: 'ask-dont-guess',
    rank: 1,
    label: 'Asked instead of guessing',
    lesson:
      'Where the answer was a matter of taste rather than fact, it stopped and asked. Guessing here would have wasted the work that followed.',
    detect: (beats) => beats.find((b) => b.kind === 'question'),
  },
  {
    id: 'conceded',
    rank: 4,
    label: 'Changed its mind when challenged',
    lesson:
      'It was pushed back on and it agreed rather than defending its first answer. Being corrected quickly is cheaper than being wrong slowly.',
    detect: (beats) => beats.find((b) => b.kind === 'narration' && CONCEDES.test(b.text ?? '')),
  },
  {
    id: 'narrowed',
    rank: 3,
    label: 'Narrowed down instead of guessing',
    lesson:
      'A long run of searches, each one using what the last one found. This is how you locate a cause in code you do not know by heart.',
    detect: (beats) => {
      let run: Beat[] = [];
      for (const b of beats) {
        if (isLook(b)) {
          run.push(b);
          if (run.length >= 5) return run[0];
        } else if (b.kind !== 'narration') {
          run = [];
        }
      }
      return undefined;
    },
  },
  {
    id: 'automated',
    label: 'Automated a repetitive check',
    rank: 3,
    lesson:
      'The same check had to happen many times, so it wrote a program to run it rather than doing it by hand. Machines do not get bored or skip step fourteen.',
    detect: (beats) => {
      // Real automation means repetition, not merely writing a script. One
      // shell loop over a few files is ordinary; it counts only when the loop
      // was itself a check, or when there was more than one.
      const loops = beats.filter((b) => b.explain?.looped);
      const checking = loops.find((b) => b.explain?.intent === 'verify' || b.explain?.intent === 'inspect');
      if (checking) return checking;
      if (loops.length >= 2) return loops[0];
      const scripts = beats.filter((b) => b.explain?.headline.startsWith('Ran the helper script'));
      return scripts.length >= 3 ? scripts[0] : undefined;
    },
  },
  {
    id: 'wrote-a-tool',
    label: 'Built a tool to answer the question',
    rank: 6,
    lesson:
      'Instead of reasoning about what the answer probably is, it wrote a throwaway program to compute the real one. Counting beats estimating.',
    detect: (beats) => {
      const wrote = beats.filter((b) => b.explain?.headline.includes('throwaway program'));
      return wrote.length >= 2 ? wrote[0] : undefined;
    },
  },
  {
    id: 'recovered',
    rank: 4,
    label: 'Recovered from a failure',
    lesson:
      'Something failed and it adjusted rather than starting over. Most of the work is reacting to what did not go to plan.',
    detect: (beats) => {
      const err = beats.findIndex((b) => b.kind === 'error');
      if (err < 0) return undefined;
      return beats.slice(err + 1).some((b) => b.kind !== 'narration') ? beats[err] : undefined;
    },
  },
  {
    id: 'small-change',
    rank: 5,
    label: 'Made a small, precise change',
    lesson:
      'Hours of looking produced only a handful of changed lines. The work was in finding the right place, not in typing.',
    detect: (beats) => {
      const changes = beats.filter(isChange);
      if (changes.length === 0 || changes.length > 3) return undefined;
      const lines = changes.reduce((n, b) => n + (b.edit?.added ?? 0) + (b.edit?.removed ?? 0), 0);
      const looks = beats.filter(isLook).length;
      return lines > 0 && lines <= 12 && looks >= 5 ? changes[0] : undefined;
    },
  },
  {
    id: 'checked-real-thing',
    rank: 5,
    label: 'Checked the real thing, not the plan',
    lesson:
      'It went and looked at the actual running app or service instead of trusting what the code implied. The system is the source of truth.',
    detect: (beats) => beats.find((b) => b.kind === 'screenshot'),
  },
];

/** Find the habits on display in one chapter, most instructive first. */
export function findMoments(chapter: Chapter): TeachingMoment[] {
  const body = chapter.beats.filter((b) => b.kind !== 'human');
  const out: Array<TeachingMoment & { rank: number }> = [];
  for (const rule of RULES) {
    const anchor = rule.detect(body);
    if (!anchor) continue;
    out.push({ id: rule.id, label: rule.label, lesson: rule.lesson, beatId: anchor.id, rank: rule.rank });
  }
  out.sort((a, b) => a.rank - b.rank);
  // Two callouts in one chapter is plenty; more turns advice into wallpaper.
  return out.slice(0, 2).map(({ rank: _rank, ...m }) => m);
}

/**
 * A lesson repeated in half the chapters stops being a lesson. Keep at most
 * three showings of each habit, spread across the session so the viewer meets
 * it early, sees it again in the middle, and recognises it at the end.
 */
export function thinMoments(chapters: Chapter[]): void {
  const where = new Map<string, number[]>();
  chapters.forEach((c, i) => {
    for (const m of c.moments) {
      const list = where.get(m.id) ?? [];
      list.push(i);
      where.set(m.id, list);
    }
  });

  const keep = new Set<string>();
  for (const [id, idx] of where) {
    const picks =
      idx.length <= 3 ? idx : [idx[0], idx[Math.floor(idx.length / 2)], idx[idx.length - 1]];
    for (const i of picks) keep.add(`${id}@${i}`);
  }

  chapters.forEach((c, i) => {
    c.moments = c.moments.filter((m) => keep.has(`${m.id}@${i}`));
  });
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Count what happened in terms that need no technical vocabulary. */
function didLine(chapter: Chapter): string {
  const b = chapter.beats;
  const parts: string[] = [];
  const looks = b.filter(isLook).length;
  const changes = b.filter(isChange).length;
  const lines = b.reduce((n, x) => n + (x.edit?.added ?? 0) + (x.edit?.removed ?? 0), 0);
  const checks = b.filter((x) => x.explain?.intent === 'verify' || x.kind === 'screenshot').length;
  const ships = b.filter((x) => x.explain?.intent === 'ship' || x.kind === 'deliverable').length;
  const lookups = b.filter((x) => x.kind === 'lookup').length;

  if (looks) parts.push(`${looks} ${looks === 1 ? 'search' : 'searches and reads'} through the code`);
  if (lookups) parts.push(`${plural(lookups, 'lookup')} on the web or in a connected service`);
  if (changes) parts.push(`${plural(changes, 'edit')} touching ${plural(lines, 'line')}`);
  if (checks) parts.push(`${plural(checks, 'check')} against the running app`);
  if (ships) parts.push(`${plural(ships, 'release step')}`);
  if (parts.length === 0) return 'A conversation, with nothing changed.';

  const last = parts.pop() as string;
  return `${parts.length ? `${parts.join(', ')}, and ${last}` : last}.`;
}

/**
 * Why working this way makes sense.
 *
 * Several phrasings per phase, chosen by how many chapters of that phase have
 * already gone by. A reader who meets the same sentence twenty times stops
 * reading it, which defeats the point of writing it at all.
 */
const WHY: Record<string, string[]> = {
  investigate: [
    'No code changed here, and that is the point. The goal was to find where the problem actually lives before touching anything.',
    'Still reading, still not editing. Every search narrows the number of places the cause could be hiding.',
    'This is the unglamorous part: building a picture of how the existing thing works before disturbing it.',
  ],
  implement: [
    'The change is made only after the surrounding code was read. Small and precise beats large and hopeful.',
    'Now the edit. Notice how little is changed compared with how much was read to find the spot.',
    'The work becomes real here. The reading that came before it is what makes the change safe.',
  ],
  verify: [
    'This step exists to disprove its own claim. Anyone can say a fix works; this is what checking looks like.',
    'Back to the running thing to see for itself. A change that has not been observed working is still a guess.',
    'Testing is not ceremony. It is the difference between believing the fix worked and knowing it did.',
  ],
  deliver: [
    'The work is being put where real people will meet it. Shipping is a separate skill from building.',
    'Getting it out is its own job, with its own ways to fail. Building it was only half the task.',
    'This is the handover to the outside world, where mistakes are expensive to take back.',
  ],
  discuss: [
    'Nothing was built here. Agreeing on what to do is cheaper than building the wrong thing and undoing it.',
    'Talk, not code. Thinking costs minutes; the wrong thing built costs days.',
    'A pause to settle the goal. Speed on the wrong road is not progress.',
  ],
};

function whyLine(chapter: Chapter, variant: number): string {
  const b = chapter.beats;
  const changed = b.some(isChange);
  const asked = b.some((x) => x.kind === 'question');
  const failed = b.some((x) => x.kind === 'error');
  const idle = b.filter((x) => x.kind !== 'narration' && x.kind !== 'human').length === 0;

  if (asked) {
    return 'This step hit a fork where the right answer was a judgement call, not a fact. It stopped and asked rather than picking for you.';
  }
  if (chapter.phase === 'implement' && failed) {
    return 'The change did not work first time. Watch how it narrows down rather than starting over.';
  }
  const key = chapter.phase === 'discuss' || (!changed && idle) ? 'discuss' : chapter.phase;
  const options = WHY[key] ?? WHY.investigate;
  return options[variant % options.length];
}

/** One-line restatement of what was asked. */
function askedLine(chapter: Chapter): string {
  const raw = chapter.prompt?.replace(/\s+/g, ' ').trim();
  if (!raw) return 'Continuing from the previous step, with no new instruction.';
  return raw.length > 180 ? `${raw.slice(0, 177)}…` : raw;
}

/** One chapter, small enough that a dozen fit in a single request. */
export function chapterDigest(
  chapter: Chapter,
  carry: { moves: boolean; failures: boolean } | 'reader' | 'student' = 'reader',
): string {
  const want = typeof carry === 'string' ? { moves: carry === 'student', failures: carry === 'student' } : carry;
  const s = chapter.summary;
  const ask = chapter.prompt ? chapter.prompt.replace(/\s+/g, ' ').trim().slice(0, 160) : '(continuing)';
  const acts = chapter.beats
    .filter((b) => b.kind === 'command' || b.kind === 'edit' || b.kind === 'write' || b.kind === 'lookup')
    .map((b) => (b.kind === 'lookup' && b.lookup ? `${b.lookup.what} (${b.lookup.service})` : b.tool?.description ?? b.explain?.headline ?? ''))
    .filter(Boolean)
    .slice(0, 10);
  const facts = [
    s.edits ? `${s.edits} edits` : '',
    s.commandsRun ? `${s.commandsRun} commands` : '',
    s.lookups ? `${s.lookups} lookups outside the project` : '',
    s.screenshots ? `${s.screenshots} screenshots` : '',
    s.errors ? `${s.errors} failures` : '',
  ].filter(Boolean).join(', ');
  // A student's briefing is asked to name the technique and say why each move
  // followed the last. The model can only do that if it is shown the moves
  // and the failures, so a mode that asks for that carries them (modes.ts).
  const moves = want.moves
    ? chapter.beats
        .filter((b) => b.move)
        .map((b) => b.move!.kind + (b.move!.from ? `←${b.move!.from}` : ''))
        .slice(0, 16)
    : [];
  const failures = want.failures
    ? (chapter.recoveries ?? []).map((r) => `${r.failure}: ${r.what} → ${r.outcome}`).slice(0, 4)
    : [];
  return [
    `CHAPTER ${chapter.index} (${chapter.phase}) — asked: "${ask}"`,
    `  did: ${facts || 'talk only'}`,
    acts.length ? `  steps: ${acts.join('; ').slice(0, 500)}` : '',
    moves.length ? `  moves: ${moves.join('; ')}` : '',
    failures.length ? `  failures: ${failures.join('; ').slice(0, 400)}` : '',
    chapter.outcome ? `  ended: "${chapter.outcome.replace(/\s+/g, ' ').slice(0, 180)}"` : '',
  ].filter(Boolean).join('\n');
}

export function buildBriefing(chapter: Chapter, variant = 0): Briefing {
  return { asked: askedLine(chapter), did: didLine(chapter), why: whyLine(chapter, variant) };
}
