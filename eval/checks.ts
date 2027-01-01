/**
 * The reader contract: what must be true of every page before it is shown to
 * someone who does not write code.
 *
 * Each check is mechanical and names its evidence, so a failure is a thing to
 * fix rather than an opinion. The rules come from the project's own history
 * (AGENTS.md): nothing invented, caps that say what they hide, redaction that
 * reaches every output, and pages whose script actually runs.
 */

import { homedir, userInfo } from 'node:os';
import { basename } from 'node:path';
import { countWords } from '../core/src/article.ts';
import type { Article, Beat, Playback } from '../core/src/model.ts';

export type Severity = 'fail' | 'warn';

export interface Finding {
  check: string;
  severity: Severity;
  /** The exact text or value that failed, short enough to read in a table. */
  evidence: string;
  view: 'article' | 'playback' | 'both';
}

export interface Subject {
  playback: Playback;
  article: Article;
  articleHtml: string;
  playbackHtml: string;
  /** Visible text after rendering, when Chrome was available. */
  articleText?: string;
  /** The article as a reader sees it: hidden and folded elements removed. */
  articleVisibleText?: string;
  playbackText?: string;
  articleErrors?: string[];
  playbackErrors?: string[];
  redactionReport: string;
  /** Literal terms from redact.json, which must never appear anywhere. */
  userTerms: string[];
}

export interface Metrics {
  chapters: number;
  beats: number;
  sections: number;
  articleWords: number;
  readingMinutes: number;
  weakHeadings: number;
  misclassifiedCommands: number;
  commandBeats: number;
  explainedCommands: number;
  jargonPer1000: number;
  visibleWords: number;
  articleKB: number;
  playbackKB: number;
}

const clip = (s: string, n = 110): string => (s.length > n ? `${s.slice(0, n)}…` : s).replace(/\s+/g, ' ');

/** Text that only the harness or a tool protocol would ever say. */
const MACHINE_NOISE: RegExp[] = [
  /system-reminder/i,
  /Permission for this action was denied/i,
  /auto mode classifier/i,
  /agentId:/,
  /internal metadata/i,
  /Tab Context:/,
  /do not mention (?:this )?to (?:the )?user/i,
  /<antml/i,
  /\[object Object\]/,
  /tool_use_id/,
  /This tool result is/i,
];

const CREDENTIALS: Array<[string, RegExp]> = [
  ['anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['aws key', /AKIA[0-9A-Z]{16}/],
  ['github token', /gh[pousr]_[A-Za-z0-9]{36}/],
  ['jwt', /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ['google key', /AIza[0-9A-Za-z_-]{35}/],
];

/** Nouns the templates count, which must agree in number with their count. */
const COUNTED_NOUNS =
  'milestones|files|habits|decisions|takeaways|chapters|steps|commands|edits|screenshots|questions|errors|sessions|lines|exchanges|lessons|replacements|rules';

/** Words a non-programmer would have to look up. Counted, not banned. */
const JARGON =
  /\b(?:grep|regex|stdout|stderr|heredoc|npm|npx|git|commit|CLI|JSON|API|endpoint|refactor|boolean|null|repo|diff|merge|rebase|SHA|UUID|TypeScript|JavaScript|Python|runtime|compile[sd]?|linter|lint|sed|awk|curl|bash|shell|CI|stack trace|dependency|dependencies|payload|schema|parse[sd]?|parser|async|callback|middleware|backend|frontend|localhost|env var|environment variable|config)\b/g;

/** Sentences that are still in the middle of doing something, not a result. */
const MID_FLOW = /\b(?:let me|i'll|i will|now i|next,? i|i'm going to|going to)\b/i;

export function proseOf(article: Article): string {
  const parts: string[] = [article.title, article.standfirst, article.context.framing, article.context.situation ?? ''];
  for (const s of article.sections) {
    parts.push(s.heading, s.aiSummary ?? '', ...s.narrative, s.finding ?? '', s.whyItMattered ?? '', s.howItWorked ?? '', s.codeExplained ?? '', s.bridge ?? '');
  }
  for (const l of article.lessons ?? []) parts.push(l.lesson, l.withoutIt ?? '');
  for (const d of article.decisions) parts.push(d.oneLine ?? '', d.consequence ?? '');
  if (article.outcome.closing) parts.push(article.outcome.closing);
  if (article.structure?.overview) parts.push(article.structure.overview);
  return parts.filter(Boolean).join('\n');
}

/** A heading that names a file, repeats the prompt, or trails off teaches nothing. */
export function headingIsWeak(heading: string, ask?: string): string | undefined {
  const h = heading.trim();
  if (h.split(/\s+/).length < 3) return 'too short';
  if (/…$|\.\.\.$/.test(h)) return 'trails off';
  if (/\b[\w-]+\.(?:md|ts|tsx|js|mjs|py|gd|json|html|css|yml|yaml|toml|sh|swift|kt|rs|go)\b/i.test(h)) return 'names a file';
  if (ask) {
    const a = ask.toLowerCase().replace(/\s+/g, ' ').trim();
    const hh = h.toLowerCase().replace(/\s+/g, ' ');
    if (a.startsWith(hh.slice(0, 30)) || hh.startsWith(a.slice(0, 30))) return 'repeats the prompt';
  }
  return undefined;
}

function* beats(p: Playback): Generator<Beat> {
  for (const c of p.chapters) for (const b of c.beats) yield b;
}

export function runChecks(s: Subject): { findings: Finding[]; metrics: Metrics } {
  const f: Finding[] = [];
  const add = (check: string, severity: Severity, evidence: string, view: Finding['view'] = 'both') =>
    f.push({ check, severity, evidence, view });

  // --- the page's own script ran ---------------------------------------
  for (const e of s.articleErrors ?? []) add('page-script-runs', 'fail', clip(e), 'article');
  for (const e of s.playbackErrors ?? []) add('page-script-runs', 'fail', clip(e), 'playback');

  // --- nothing the harness said reaches the reader ---------------------
  for (const [view, text] of [['article', s.articleText], ['playback', s.playbackText]] as const) {
    if (!text) continue;
    for (const re of MACHINE_NOISE) {
      const m = text.match(re);
      if (m) {
        const at = text.indexOf(m[0]);
        add('no-machine-noise', 'fail', clip(text.slice(Math.max(0, at - 40), at + 80)), view);
      }
    }
  }

  // --- identity and credentials never leave the machine ----------------
  const home = homedir();
  const user = basename(home);
  const identity: Array<[string, string]> = [['home directory', home]];
  if (user.length >= 5) identity.push(['username', user]);
  for (const t of s.userTerms) if (t.length >= 4) identity.push(['redact.json term', t]);
  for (const [view, html] of [['article', s.articleHtml], ['playback', s.playbackHtml]] as const) {
    for (const [what, needle] of identity) {
      const i = html.indexOf(needle);
      if (i >= 0) add('no-identity-leak', 'fail', `${what}: ${clip(html.slice(Math.max(0, i - 30), i + needle.length + 30), 140)}`, view);
    }
    for (const [what, re] of CREDENTIALS) {
      const m = html.match(re);
      if (m) add('no-credentials', 'fail', `${what}: ${m[0].slice(0, 12)}…`, view);
    }
  }
  for (const [what, needle] of identity) {
    if (s.redactionReport.includes(needle)) add('redaction-report-is-clean', 'fail', `${what} appears in the report`);
  }

  // --- learn: the teaching parts are there and point at real milestones --
  if (s.article.mode === 'learn' && s.article.engine !== 'heuristic') {
    const d = s.article.decomposition ?? [];
    if (d.length < 2) add('decomposition-present', 'fail', `${d.length} sub-problems; a learn page shows how the ask was broken down`, 'article');
    for (const x of d) if (x.seenIn !== undefined && (x.seenIn < 1 || x.seenIn > s.article.sections.length)) add('decomposition-present', 'fail', `"${clip(x.subproblem)}" points at milestone ${x.seenIn}`, 'article');
    const asked = s.article.sections.filter((x) => x.predict);
    if (s.article.sections.length && asked.length < Math.ceil(s.article.sections.length / 2)) add('predict-has-answer', 'warn', `${asked.length} of ${s.article.sections.length} milestones ask a question first`, 'article');
    for (const x of asked) if (!x.aiSummary && !x.narrative.length) add('predict-has-answer', 'fail', `milestone ${x.number} asks "${clip(x.predict!)}" and says nothing that answers it`, 'article');
  }

  // --- counts agree in number -------------------------------------------
  const nounRe = new RegExp(`\\b1 (?:${COUNTED_NOUNS})\\b`, 'g');
  for (const [view, text] of [['article', s.articleText], ['playback', s.playbackText]] as const) {
    if (!text) continue;
    const seen = new Set<string>();
    for (const m of text.matchAll(nounRe)) {
      if (seen.has(m[0])) continue;
      seen.add(m[0]);
      const at = m.index ?? 0;
      add('counts-agree-in-number', 'fail', clip(text.slice(Math.max(0, at - 20), at + 40)), view);
    }
  }

  // --- template sentences are whole -------------------------------------
  const prose = proseOf(s.article);
  for (const re of [/of what should,/, /\s,(?=\s|$)/, /\s\.(?=\s|$)/, /\bthe the\b/i, /\ba an?\b/i]) {
    const m = prose.match(re);
    if (m) {
      const at = prose.indexOf(m[0]);
      add('template-grammar', 'fail', clip(prose.slice(Math.max(0, at - 50), at + 50)), 'article');
    }
  }

  // --- only shell commands are shown as commands ------------------------
  const misclassified = new Map<string, number>();
  let commandBeats = 0;
  let explained = 0;
  for (const b of beats(s.playback)) {
    if (b.kind !== 'command' && b.kind !== 'error') continue;
    // A session error carries no tool and is drawn as one, not as a command.
    if (!b.tool) continue;
    commandBeats++;
    if (b.explain) explained++;
    const name = b.tool.name;
    if (name !== 'Bash') misclassified.set(name, (misclassified.get(name) ?? 0) + 1);
  }
  const misTotal = [...misclassified.values()].reduce((a, b) => a + b, 0);
  if (misTotal) {
    add(
      'commands-are-shell',
      'fail',
      [...misclassified.entries()].map(([n, c]) => `${n}×${c}`).join(', '),
      'playback',
    );
  }

  // --- a cap says what it hides -----------------------------------------
  let truncatedBeats = 0;
  for (const b of beats(s.playback)) if (b.tool?.truncated || b.tool?.detailOmitted) truncatedBeats++;
  if (s.playbackText && truncatedBeats > 0 && !/\d+ more lines?\b|output truncated/.test(s.playbackText)) {
    add('truncation-is-visible', 'fail', `${truncatedBeats} truncated commands, no "… N more lines" on the page`, 'playback');
  }
  const hunkTruncated = s.article.sections.filter((x) => (x.change?.hunkTruncated ?? 0) > 0).length;
  if (s.articleText && hunkTruncated > 0 && !/\d+ more lines?\b/.test(s.articleText)) {
    add('truncation-is-visible', 'fail', `${hunkTruncated} shortened diffs, no "… N more lines" on the page`, 'article');
  }

  // --- headings say what was achieved -----------------------------------
  let weak = 0;
  for (const sec of s.article.sections) {
    const why = headingIsWeak(sec.heading, sec.ask);
    if (!why) continue;
    weak++;
    // The offline engine is known to title from the prompt; a model is not allowed to.
    add('headings-say-what-was-achieved', s.article.engine === 'heuristic' ? 'warn' : 'fail', `#${sec.number} "${clip(sec.heading, 70)}" (${why})`, 'article');
  }

  // --- a quote is a quote -----------------------------------------------
  for (const sec of s.article.sections) {
    if (!sec.quote) continue;
    // chapterIndex is the chapter's own 1-based number, not an array position.
    const chapter = s.playback.chapters.find((c) => c.index === sec.chapterIndex);
    const said = (sec.allNarration ?? chapter?.beats.filter((b) => b.kind === 'narration').map((b) => b.text ?? '') ?? []).join('\n');
    if (!said.includes(sec.quote.slice(0, 40))) add('quotes-are-verbatim', 'fail', `#${sec.number} "${clip(sec.quote, 80)}"`, 'article');
  }

  // --- the closing line of a milestone is a result ----------------------
  for (const sec of s.article.sections) {
    const t = sec.finding?.trim();
    if (!t) continue;
    if (t.endsWith(':') || MID_FLOW.test(t)) add('finding-is-a-conclusion', 'warn', `#${sec.number} "${clip(t, 90)}"`, 'article');
  }

  // --- every milestone has something to show ----------------------------
  for (const sec of s.article.sections) {
    const hasWords = !!(sec.aiSummary || sec.narrative.length || sec.finding);
    const hasThing = !!(sec.keyCommands?.length || sec.change || sec.image || sec.ask);
    if (!hasWords) add('milestone-has-substance', 'fail', `#${sec.number} "${clip(sec.heading, 60)}" has no prose`, 'article');
    else if (!hasThing && sec.number !== 1) add('milestone-shows-nothing', 'warn', `#${sec.number} "${clip(sec.heading, 60)}" has words but no command, change, screenshot or ask`, 'article');
  }

  // --- the default article is prose; the record is one press away ------
  // Deep mode shows the record open on purpose: an engineer reads it.
  if (s.articleVisibleText && s.article.mode !== 'deep') {
    const v = s.articleVisibleText;
    for (const [what, re] of [['a shell prompt', /^\$ /m], ['a diff count', /\+\d+ −\d+/], ['a truncation marker', /\d+ more lines?\b/], ['a command transcript', /Real commands and output/]] as const) {
      const m = v.match(re);
      if (m) {
        const at = v.indexOf(m[0]);
        add('default-page-is-prose', 'fail', `${what}: ${clip(v.slice(Math.max(0, at - 40), at + 60))}`, 'article');
      }
    }
    if (s.article.sections.length && !/Show the details of this step/.test(v)) add('default-page-is-prose', 'warn', 'no fold offers the details', 'article');
  }

  // --- nothing repeats itself -------------------------------------------
  if (s.articleVisibleText) {
    const counts = new Map<string, number>();
    const UI_LABELS = /^(?:Show the details of this step|Show the files it built|What would you have picked\? Reveal the choice|In its own words|Why it mattered)$/;
    for (const line of s.articleVisibleText.split('\n')) {
      const t = line.trim();
      if (t.split(/\s+/).length < 6 || UI_LABELS.test(t)) continue;
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    for (const [t, n] of counts) if (n >= 3) add('no-repeated-sentences', 'warn', `×${n}: ${clip(t, 90)}`, 'article');
    if (s.article.decisions.length > 8) add('no-repeated-sentences', 'warn', `${s.article.decisions.length} decisions listed`, 'article');
  }

  // --- a caption needs its figure ---------------------------------------
  if (s.articleText?.includes('Where it stood when the session ended') && !s.article.closingImage) {
    add('caption-has-figure', 'fail', 'closing caption shown with no closing screenshot', 'article');
  }

  // --- the reading time is the reader's -----------------------------------
  const articleWords = countWords(s.article);
  // Visible words include code and diffs, which nobody reads at 220 wpm, so
  // this is reported as a metric rather than judged.
  const visibleWords = s.articleText ? s.articleText.split(/\s+/).filter(Boolean).length : 0;

  // --- metrics ------------------------------------------------------------
  const jargon = (prose.match(JARGON) ?? []).length;
  const proseWords = prose.split(/\s+/).filter(Boolean).length;
  const metrics: Metrics = {
    chapters: s.playback.chapters.length,
    beats: s.playback.synopsis.totals.beats,
    sections: s.article.sections.length,
    articleWords,
    readingMinutes: s.article.readingMinutes,
    weakHeadings: weak,
    misclassifiedCommands: misTotal,
    commandBeats,
    explainedCommands: explained,
    jargonPer1000: proseWords ? Math.round((jargon / proseWords) * 1000) : 0,
    visibleWords,
    articleKB: Math.round(Buffer.byteLength(s.articleHtml) / 1024),
    playbackKB: Math.round(Buffer.byteLength(s.playbackHtml) / 1024),
  };

  return { findings: f, metrics };
}
