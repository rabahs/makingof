/**
 * A post: a making-of in a folder.
 *
 *   makingof story <session> --out <dir>   digest.json, corpus.txt, guide.md,
 *                                          voice-check.md, media/
 *   (the writer)                           draft.md, by an agent or `makingof write`
 *   makingof verify <dir>                  the draft against the record
 *   makingof render <dir>                  site/: index.html, post.md, media/
 *   makingof accept / update / diff <dir>  keep what the author liked; tell
 *                                          only what happened since
 *
 * The writer can be any model in any tool. Nothing it writes is trusted:
 * verify checks every quote, number and picture against what this folder
 * holds, and an accepted section cannot change unless the author asks.
 */

import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml, frontmatterBlock, markdownToHtml, staticPage } from './markdown.ts';
import { slugOf, writeSsg, type Ssg, type SsgResult } from './ssg.ts';
import { assignToTurns, chooseForTurns, prepareMedia, scanMedia, trimLabel, type MediaItem, type PreparedMedia } from './media.ts';
import type { Playback } from './model.ts';
import { scopePlayback } from './scope.ts';
import type { NoteEntry } from './record.ts';
import { corpusOf, factsOf, normalise, pickSpine, scoreTurns, turnsOf, type StoryFacts, type TurningPoint } from './story/spine.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** prompts/ beside core/, from source and from the built package alike. */
const PROMPTS = [join(here, '..', '..', 'prompts'), join(here, '..', 'prompts')].find((p) => existsSync(join(p, 'story.md'))) ?? join(here, '..', '..', 'prompts');

export interface Digest {
  kind: 'makingof.digest';
  version: 1;
  mode: 'story';
  createdAt: string;
  session: { id: string; title: string; project: string; startedAt: string; endedAt: string; models: string[]; stillOpen: boolean };
  /** Where each source stopped, so an update knows what is new. */
  sources: Array<{ sessionId: string; lastChapter: number; lastAt: string }>;
  scope?: { from?: string; to?: string; fromChapter: number; toChapter: number; of: number };
  facts: StoryFacts;
  turningPoints: TurningPoint[];
  /** Every message the author typed, verbatim (redacted). */
  turns: Array<{ id: string; chapter: number; at: string; prompt: string }>;
  media: PreparedMedia[];
  /** Media found but not prepared, by turn; the writer can ask for one. */
  mediaAvailable: Array<{ id: string; name: string; kind: string; at: string; turn?: string; version?: string }>;
  notes: NoteEntry[];
}

export interface CreatePostOptions {
  dir: string;
  playback: Playback;
  /** The bounds as asked for, to repeat them on an update. */
  scope?: { from?: string; to?: string };
  mediaDirs?: string[];
  notes?: NoteEntry[];
  notesRoot?: string;
  redact: (s: string) => string;
  clipSeconds?: number;
  perTurnMedia?: number;
  voicePrompt?: string;
}

/** Build the folder a writer works in. */
export async function createPost(o: CreatePostOptions): Promise<Digest> {
  const dir = resolve(o.dir);
  mkdirSync(dir, { recursive: true });
  const p = o.playback;
  const turns = turnsOf(p);
  const scanned = assignToTurns(scanMedia(o.mediaDirs ?? [], { notes: o.notes, notesRoot: o.notesRoot, redact: o.redact }), turns);
  const perTurn = new Map<string, number>();
  for (const m of scanned) if (m.turn) perTurn.set(m.turn, (perTurn.get(m.turn) ?? 0) + 1);
  const scored = scoreTurns(turns, perTurn);
  const spine = pickSpine(scored);
  const chosen = chooseForTurns(scanned, spine.map((s) => s.id), o.perTurnMedia ?? 2);
  const prepared = await prepareMedia(chosen, dir, { clipSeconds: o.clipSeconds });
  const preparedIds = new Set(prepared.map((m) => m.id));
  const notes = (o.notes ?? [])
    .filter((n) => n.ts >= p.session.startedAt && n.ts <= new Date(Date.parse(p.session.endedAt) + 2 * 3600_000).toISOString())
    .map((n) => ({ ...n, what: o.redact(n.what), why: n.why ? o.redact(n.why) : undefined }));

  const last = p.chapters[p.chapters.length - 1];
  const digest: Digest = {
    kind: 'makingof.digest',
    version: 1,
    mode: 'story',
    createdAt: new Date().toISOString(),
    session: {
      id: p.session.id,
      title: p.session.title,
      project: p.session.projectName,
      startedAt: p.session.startedAt,
      endedAt: p.session.endedAt,
      models: p.session.models,
      stillOpen: Boolean(p.session.stillOpen),
    },
    sources: [{ sessionId: p.session.id, lastChapter: last.index, lastAt: last.endedAt }],
    scope: p.scope ? { from: o.scope?.from, to: o.scope?.to, fromChapter: p.scope.fromChapter, toChapter: p.scope.toChapter, of: p.scope.of } : undefined,
    facts: factsOf(p, turns, scored),
    turningPoints: spine,
    turns: turns.map((t) => ({ id: t.id, chapter: t.chapters[0].index, at: t.at, prompt: t.prompt })),
    media: prepared,
    mediaAvailable: scanned.filter((m) => !preparedIds.has(m.id)).map((m) => ({ id: m.id, name: m.name, kind: m.kind, at: m.at, turn: m.turn, version: m.version })),
    notes,
  };
  writeFileSync(join(dir, 'digest.json'), `${JSON.stringify(digest, null, 2)}\n`);
  // Where each found file really is, so a writer can ask for one more. Local
  // only: the paths include the home folder and never reach a page.
  writeFileSync(join(dir, '.media-sources.json'), `${JSON.stringify(Object.fromEntries(scanned.map((m) => [m.id, m])), null, 2)}\n`);
  writeFileSync(join(dir, 'corpus.txt'), `${corpusOf(p)}\n`);
  copyFileSync(join(PROMPTS, 'story.md'), join(dir, 'guide.md'));
  copyFileSync(o.voicePrompt ?? join(PROMPTS, 'voice-check.md'), join(dir, 'voice-check.md'));
  return digest;
}

/** Prepare media the digest listed but did not prepare, by id (`makingof media <post> --add m45`). */
export async function addMedia(dir: string, ids: string[], clipSeconds?: number): Promise<PreparedMedia[]> {
  const root = resolve(dir);
  const digest = readDigest(root);
  const srcPath = join(root, '.media-sources.json');
  if (!existsSync(srcPath)) throw new Error('This post has no record of where its media came from; run makingof story again with --media.');
  const sources = JSON.parse(readFileSync(srcPath, 'utf8')) as Record<string, MediaItem>;
  const have = new Set(digest.media.map((m) => m.id));
  const want = ids.filter((id) => !have.has(id));
  const unknown = want.filter((id) => !sources[id]);
  if (unknown.length) throw new Error(`Not in this post's media: ${unknown.join(', ')}. The ids are in digest.json → mediaAvailable.`);
  const prepared = await prepareMedia(want.map((id) => sources[id]), root, { clipSeconds });
  digest.media.push(...prepared);
  const added = new Set(prepared.map((m) => m.id));
  digest.mediaAvailable = digest.mediaAvailable.filter((m) => !added.has(m.id));
  writeFileSync(join(root, 'digest.json'), `${JSON.stringify(digest, null, 2)}\n`);
  return prepared;
}

export function readDigest(dir: string): Digest {
  const p = join(resolve(dir), 'digest.json');
  if (!existsSync(p)) throw new Error(`No digest.json in ${dir}. Start a post with: makingof story <session> --out ${dir}`);
  return JSON.parse(readFileSync(p, 'utf8')) as Digest;
}

// ---------------------------------------------------------------- reading a draft

export interface DraftSection {
  /** The turn ids it names, joined, or its heading when it names none. */
  key: string;
  heading: string;
  turns: string[];
  text: string;
  line: number;
}

const MARKER = /^<!--\s*(t\d+(?:[\s,]+t\d+)*)\s*-->\s*$/;
const DISCLOSURE = /<!--\s*makingof:disclosure\s*-->[\s\S]*?<!--\s*\/makingof:disclosure\s*-->/;

/** The draft split at its ## headings; everything before the first is the head. */
export function sectionsOf(md: string): DraftSection[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const out: DraftSection[] = [];
  let cur: DraftSection = { key: 'head', heading: '', turns: [], text: '', line: 1 };
  const body: string[] = [];
  const flush = () => {
    cur.text = body.join('\n').trim();
    out.push(cur);
    body.length = 0;
  };
  lines.forEach((l, i) => {
    const h = /^##\s+(.+?)\s*$/.exec(l);
    if (h) {
      flush();
      cur = { key: h[1], heading: h[1], turns: [], text: '', line: i + 1 };
      return;
    }
    const m = MARKER.exec(l.trim());
    if (m && cur.key !== 'head' && !cur.turns.length) {
      cur.turns = m[1].split(/[\s,]+/);
      cur.key = cur.turns.join(' ');
      return;
    }
    body.push(l);
  });
  flush();
  return out;
}

/**
 * True when the only differences between an accepted text and its new form
 * are numbers an update listed as stale, each changed from its old value to
 * its new one. Everything else must be exactly as it was.
 */
export function onlyStaleChanged(accepted: string, now: string, stale: ReadonlyArray<readonly [string, string]>): boolean {
  const split = (s: string) => s.replace(/\s+/g, ' ').trim().split(/(\d[\d,]*(?:\.\d+)?)/);
  const a = split(accepted);
  const b = split(now);
  if (a.length !== b.length) return false;
  const pairs = new Set(stale.map(([o, n]) => `${o}→${n}`));
  return a.every((x, i) => {
    if (x === b[i]) return true;
    if (i % 2 === 0) return false; // words, not numbers
    return pairs.has(`${x.replace(/,/g, '')}→${b[i].replace(/,/g, '')}`);
  });
}

export function hashOf(s: string): string {
  return createHash('sha256').update(s.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 16);
}

/** Prose with quotes, code, links, comments and brackets taken out: what numbers are checked in. */
function proseOnly(md: string): string {
  return md
    .replace(DISCLOSURE, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/\[Author:[^\]]*\]/gi, ' ')
    .replace(/^\s*>(?!\s?\*\*(?:I asked|I wrote|I said|I replied|I answered|Me)).*$/gim, ' ')
    .replace(/["“][^"”\n]*["”]/g, ' ')
    .replace(/<[^>]+>/g, ' ');
}

/** A blockquote that restates the author's own message: "> **I asked:** …". */
const RESTATED = /^\*\*(?:I asked|I wrote|I said|I replied|I answered|Me):?\*\*:?\s*/i;

/**
 * The author's messages as the draft restates them, with the line each is on.
 * These are edited for clarity on purpose; they are checked for belonging to a
 * real message, not for being word for word.
 */
export function restatementsOf(md: string): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  md.replace(DISCLOSURE, (m) => m.replace(/[^\n]/g, ' ')).split('\n').forEach((raw, i) => {
    const bq = /^\s*>\s?(.*)$/.exec(raw);
    if (bq && RESTATED.test(bq[1].trim())) out.push({ text: bq[1].trim().replace(RESTATED, ''), line: i + 1 });
  });
  return out;
}

const STOP = new Set('the and for you are was were with that this have has had not but can could would should what when where which there their they them then than from into about your our its it his her she him who how why all any some just also very more most only over such been being did does doing done get got make made let lets like want need see use used way well yes ok okay please now one two'.split(' '));

/** The words that carry a message's substance, trimmed so a typo or a plural still matches. */
function substance(s: string): Set<string> {
  return new Set((s.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((w) => !STOP.has(w)).map((w) => w.slice(0, 5)));
}

/** How much of a restatement's substance is in the message it restates, from 0 to 1. */
export function overlapOf(restated: string, original: string): number {
  const r = substance(restated);
  if (!r.size) return 0;
  const o = substance(original);
  let n = 0;
  for (const w of r) if (o.has(w)) n++;
  return n / r.size;
}

/** The quotes a draft makes: "double-quoted" spans and plain blockquote lines. */
export function quotesOf(md: string): Array<{ text: string; line: number }> {
  const out: Array<{ text: string; line: number }> = [];
  const lines = md.replace(DISCLOSURE, (m) => m.replace(/[^\n]/g, ' ')).split('\n');
  let inFence = false;
  lines.forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence;
    if (inFence) return;
    // Captions and link targets are the writer's own words, not quotes.
    const line = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/`[^`]*`/g, '').replace(/\[Author:[^\]]*\]/gi, '').replace(/!?\[[^\]]*\]\([^)]*\)/g, '');
    const bq = /^\s*>\s?(.*)$/.exec(line);
    if (bq) {
      if (RESTATED.test(bq[1].trim())) return;
      const t = bq[1].replace(/^\*\*[^*]+\*\*\s*/, '').replace(/^[—–-]\s.*$/, '').replace(/^\*[—–-].*\*$/, '').trim();
      if (t.length >= 12) out.push({ text: t.replace(/^["“]|["”]$/g, ''), line: i + 1 });
      return;
    }
    for (const m of line.matchAll(/["“]([^"“”]{12,})["”]/g)) out.push({ text: m[1], line: i + 1 });
  });
  return out;
}

const NUMBER = /(?<![\w.])(\d{1,3}(?:,\d{3})+|\d{2,}(?:\.\d+)?|\d\.\d+)(?![\w])/g;

function numbersIn(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.matchAll(NUMBER)) out.add(m[1].replace(/,/g, ''));
  // Dates in ISO form also count as their day and year.
  for (const m of s.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)) {
    out.add(m[1]);
    out.add(String(Number(m[3])));
    out.add(String(Number(m[2])));
  }
  return out;
}

const SLOP: Array<{ name: string; re: RegExp }> = [
  { name: 'negative parallelism', re: /\b(?:not|isn't|wasn't|aren't)\s+(?:just\s+|only\s+)?[^.;:!?]{1,40}[,;]\s+(?:but|it's|it was)\b/gi },
  { name: 'false suspense', re: /\b(?:here's the (?:thing|kicker|catch)|the result\?|the catch\?|and then something)\b/gi },
  { name: 'inflated word', re: /\b(?:delve|tapestry|testament|seamless(?:ly)?|leverag(?:e|ed|ing)|pivotal|robust|vibrant|meticulous(?:ly)?|game[- ]changer|showcas(?:e|ed|ing)|unlock(?:ed|ing)?)\b/gi },
  { name: 'sincerity marker', re: /\b(?:genuinely|honestly|truly|to be clear)\b/gi },
  { name: 'wrap-up', re: /\b(?:in conclusion|ultimately|at the end of the day|all in all)\b/gi },
  { name: 'em dash', re: /—/g },
];

export interface Issue {
  check: string;
  message: string;
  line?: number;
  fix?: string;
}

export interface VerifyReport {
  ok: boolean;
  errors: Issue[];
  warnings: Issue[];
  stats: { words: number; quotes: number; numbers: number; media: number; brackets: number; tellsPer1000: number; sections: number };
}

export interface VerifyOptions {
  /** Check this text instead of draft.md (to test an edit before saving it). */
  markdown?: string;
  /** Check locked sections against the accepted version. */
  againstAccepted?: boolean;
  /** Sections the author asked to have rewritten. */
  revise?: string[];
}

/** The draft against the record. Errors block render and accept; warnings do not. */
export function verifyPost(dir: string, opts: VerifyOptions = {}): VerifyReport {
  const root = resolve(dir);
  const digest = readDigest(root);
  const draftPath = join(root, 'draft.md');
  if (opts.markdown === undefined && !existsSync(draftPath)) {
    return { ok: false, errors: [{ check: 'draft-exists', message: 'There is no draft.md yet.', fix: 'Write draft.md following guide.md, or run: makingof write ' + dir }], warnings: [], stats: { words: 0, quotes: 0, numbers: 0, media: 0, brackets: 0, tellsPer1000: 0, sections: 0 } };
  }
  const md = opts.markdown ?? readFileSync(draftPath, 'utf8');
  const corpusRaw = readFileSync(join(root, 'corpus.txt'), 'utf8');
  const corpus = normalise(corpusRaw);
  const update = readUpdate(root);
  const errors: Issue[] = [];
  const warnings: Issue[] = [];

  if (!/^#\s+\S/m.test(md)) errors.push({ check: 'has-title', message: 'The draft has no "# Title" line.', fix: 'Start with a plain title: # The thing that was made' });

  // 1. Quotes are verbatim.
  const quotes = quotesOf(md);
  for (const q of quotes) {
    // Each piece between ellipses must be verbatim; its closing punctuation may differ, as in any quotation.
    const pieces = q.text.split(/\s*(?:…|\.\.\.)\s*/).map((s) => s.trim().replace(/[.,;:!?]+$/, '')).filter((s) => s.length >= 4);
    let at = 0;
    const missing = pieces.find((piece) => {
      const i = corpus.indexOf(normalise(piece), at);
      if (i < 0) return true;
      at = i;
      return false;
    });
    if (missing !== undefined) errors.push({ check: 'quotes-verbatim', line: q.line, message: `Not found word for word in the session: "${missing.slice(0, 120)}"`, fix: 'Copy the words exactly from corpus.txt (keep typos), shorten with … between verbatim pieces, or paraphrase without quote marks.' });
  }

  // 1b. The author's restated messages belong to messages they really sent.
  const restated = restatementsOf(md);
  const allTurns = [...digest.turns, ...(update?.turns ?? [])];
  const sectionAt = (line: number) => sectionsOf(md).filter((s) => s.line <= line).pop();
  for (const r of restated) {
    const own = sectionAt(r.line)?.turns ?? [];
    const candidates = own.length ? allTurns.filter((t) => own.includes(t.id)) : allTurns;
    const best = Math.max(0, ...candidates.map((t) => overlapOf(r.text, t.prompt)));
    const words = substance(r.text).size;
    const need = words < 3 ? 1 / Math.max(1, words) : 0.3;
    if (best < need) errors.push({ check: 'author-restated', line: r.line, message: `"${r.text.slice(0, 100)}" does not match a message of yours${own.length ? ` in ${own.join(', ')}` : ''}.`, fix: 'Restate what that message actually said, in clearer words; or name the right turn after the heading.' });
  }

  // 2. Numbers come from the record.
  const known = numbersIn(`${corpusRaw}\n${JSON.stringify(digest.facts)}\n${JSON.stringify(digest.notes)}\n${JSON.stringify(digest.media)}\n${JSON.stringify(update?.facts ?? {})}`);
  const prose = proseOnly(md);
  const numbers = [...numbersIn(prose)];
  for (const n of numbers) {
    if (!known.has(n)) {
      const line = md.split('\n').findIndex((l) => l.replace(/(\d),(?=\d{3})/g, '$1').includes(n)) + 1;
      errors.push({ check: 'numbers-sourced', line: line || undefined, message: `The number ${n} is not in the session, the facts or the notes.`, fix: 'Use the figure the record gives, or leave the number out.' });
    }
  }

  // 3. Media is the prepared media.
  const prepared = new Set([...digest.media.map((m) => m.path), ...(update?.media ?? []).map((m) => m.path)]);
  const media = [...md.matchAll(/!\[[^\]]*\]\(([^)\s]+)/g)].map((m) => m[1]);
  for (const src of media) {
    if (!prepared.has(src)) errors.push({ check: 'media-prepared', message: `${src} is not one of the prepared media.`, fix: 'Use a path from digest.json → media[].path.' });
    else if (!existsSync(join(root, src))) errors.push({ check: 'media-prepared', message: `${src} is listed but missing from the folder.`, fix: `Run makingof story again with the same --media, or remove the reference.` });
  }

  // 4. Mistakes are shown.
  const facts = update?.facts ?? digest.facts;
  if (facts.corrections + facts.admissions > 0) {
    const moments = [...digest.turningPoints, ...(update?.turningPoints ?? [])].filter((t) => t.kinds.includes('pushback') || t.kinds.includes('admission'));
    const evidence = moments.flatMap((t) => (t.kinds.includes('pushback') ? [t.prompt] : []).concat(t.aiQuotes)).map(normalise);
    const shown = quotes.some((q) => {
      const n = normalise(q.text.split(/\s*(?:…|\.\.\.)\s*/)[0] ?? '');
      return n.length >= 8 && evidence.some((e) => e.includes(n));
    });
    const pushbackTurns = new Set(moments.filter((t) => t.kinds.includes('pushback')).map((t) => t.id));
    const restatedPushback = restated.some((r) => (sectionAt(r.line)?.turns ?? []).some((id) => pushbackTurns.has(id)));
    if (!shown && !restatedPushback) errors.push({ check: 'mistakes-shown', message: `The record has ${facts.corrections} pushbacks and ${facts.admissions} admissions, and the draft quotes none of them.`, fix: 'Quote at least one moment where the author pushed back or the model admitted a mistake (digest.json → turningPoints with kinds pushback or admission).' });
  }

  // 5. Sections name their turning points.
  const sections = sectionsOf(md);
  const turnIds = new Set([...digest.turns, ...(update?.turns ?? [])].map((t) => t.id));
  for (const s of sections.filter((x) => x.key !== 'head')) {
    if (!s.turns.length) warnings.push({ check: 'turn-markers', line: s.line, message: `"${s.heading}" names no turn.`, fix: 'Put <!-- t12 --> on the line after the heading, with the turn it tells, so updates know what it covers.' });
    for (const t of s.turns) if (!turnIds.has(t)) errors.push({ check: 'turn-markers', line: s.line, message: `"${s.heading}" names ${t}, which is not a turn in the digest.` });
  }

  // 6. Brackets for the author.
  const brackets = [...md.matchAll(/\[Author:([^\]]*)\]/gi)];
  if (brackets.length) warnings.push({ check: 'author-brackets', message: `${brackets.length} bracket${brackets.length === 1 ? '' : 's'} for the author to fill: ${brackets.map((b) => b[1].trim()).slice(0, 4).join(' / ')}${brackets.length > 4 ? ' …' : ''}`, fix: 'The author replaces each [Author: …] with their own words before publishing.' });

  // Voice: structural tells, counted per thousand words.
  const words = proseOnly(md).split(/\s+/).filter(Boolean).length;
  let tells = 0;
  const named: string[] = [];
  for (const s of SLOP) {
    const n = [...md.replace(/^\s*>.*$/gm, '').matchAll(s.re)].length;
    if (n) named.push(`${s.name} ×${n}`);
    tells += n;
  }
  const per = words ? Math.round((tells / words) * 1000 * 10) / 10 : 0;
  if (per > 3) warnings.push({ check: 'voice', message: `${per} machine-writing tells per 1,000 words (${named.join(', ')}).`, fix: 'Run the voice check in voice-check.md with a fresh reader, and apply its edits.' });

  // Accepted sections stay as the author accepted them.
  if (opts.againstAccepted) {
    const accepted = readManifest(root)?.accepted;
    if (!accepted) errors.push({ check: 'accepted', message: 'Nothing has been accepted yet.', fix: `makingof accept ${dir}` });
    else {
      const stale = (update?.staleFacts ?? []).map((f) => [String(f.old), String(f.now)] as const);
      const now = new Map(sections.map((s) => [s.key, s]));
      for (const a of accepted.sections) {
        if (opts.revise?.some((r) => a.key.split(' ').includes(r) || a.key === r)) continue;
        const cur = now.get(a.key);
        if (!cur) {
          errors.push({ check: 'accepted', message: `The accepted section "${a.heading || 'the opening'}" is gone.`, fix: 'Restore it from versions/, or name it with --revise to change it.' });
          continue;
        }
        if (hashOf(cur.text) !== hashOf(a.text) && !onlyStaleChanged(a.text, cur.text, stale)) {
          errors.push({ check: 'accepted', line: cur.line, message: `"${a.heading || 'The opening'}" was accepted and has changed.`, fix: `Put it back as accepted (makingof diff ${dir} shows how), or allow it with --revise ${a.key}.` });
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { words, quotes: quotes.length, numbers: numbers.length, media: media.length, brackets: brackets.length, tellsPer1000: per, sections: sections.length - 1 },
  };
}

// ---------------------------------------------------------------- render

export interface RenderOptions {
  format: 'html' | 'md' | 'folder';
  /** Also write the post into a static site generator's layout. */
  ssg?: Ssg;
  /** The site to write into; default site/<ssg>/ inside the post folder. */
  siteRoot?: string;
  slug?: string;
  force?: boolean;
  /** Absolute URL the page will live at; needed for share previews. */
  siteUrl?: string;
  disclosure?: boolean;
  prompts?: boolean;
  credit?: boolean;
}

/** The disclosure, from facts only. The author's own part is left for them. */
export function disclosureOf(d: Digest, credit = true, receipts = true): string {
  const f = d.facts;
  const models = f.models.length ? f.models.join(', ') : 'a model';
  const span = f.days > 1 ? `${f.days} days` : 'one day';
  const tool = credit ? '[makingof](https://github.com/rabahs/makingof)' : 'makingof';
  return [
    '<!-- makingof:disclosure -->',
    `*I made this post with ${tool}: ${models} drafted it from my ${f.tool} session (${span}, ${f.prompts} messages from me) and the project's own files, and I [Author: one verb for your part, e.g. "edited it line by line"]. Everything in quotation marks is copied from the session word for word. My own messages are edited for spelling and clarity${receipts ? '; the list below has each one as I typed it' : ''}.*`,
    '<!-- /makingof:disclosure -->',
  ].join('\n');
}

function receipts(d: Digest): string {
  const rows = d.turns.map((t) => `- *${t.at.slice(0, 10)}, chapter ${t.chapter}:* ${t.prompt.replace(/\s+/g, ' ').replace(/[<>]/g, (c) => (c === '<' ? '&lt;' : '&gt;'))}`);
  return ['<details>', `<summary>Every message I typed, verbatim (${d.turns.length})</summary>`, '', ...rows, '', '</details>'].join('\n');
}

/** A clip with its poster and caption, which Markdown image syntax cannot carry. */
function videoFigure(src: string, caption: string, poster?: string): string {
  return `<figure><video src="${escapeHtml(src)}"${poster ? ` poster="${escapeHtml(poster)}"` : ''} controls muted playsinline preload="metadata"></video>${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ''}</figure>`;
}

/**
 * Two plain sentences at most, from the first paragraph of prose, for search
 * results and link previews: brackets left for the author are skipped, and it
 * ends at a sentence, never mid-word.
 */
export function descriptionOf(md: string): string {
  const para = md
    .split('\n\n')
    .map((b) => b.replace(/\[Author:[^\]]*\]/gi, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim())
    .find((b) => b && !/^[#<!>|-]/.test(b)) ?? '';
  const sentences = para.match(/[^.!?]+[.!?]+(?=\s|$)/g) ?? [para];
  let out = '';
  for (const s of sentences) {
    if ((out + s).trim().length > 200 && out) break;
    out += s;
    if (out.length > 120) break;
  }
  out = out.trim();
  return out.length > 220 ? `${out.slice(0, out.lastIndexOf(' ', 217))}…` : out;
}

/** "17 days · 115 messages · 15 pushbacks · 66 context resets": the facts a card carries. */
export function factsLine(f: StoryFacts): string {
  const part = (n: number, one: string, many = `${one}s`) => (n > 0 ? `${n.toLocaleString('en')} ${n === 1 ? one : many}` : '');
  return [part(f.days, 'day'), part(f.prompts, 'message'), part(f.corrections, 'pushback'), part(f.contextResets, 'context reset')].filter(Boolean).join(' · ');
}

/**
 * The picture a link preview shows: the post's first picture, darkened at the
 * foot, with the title and the facts. Needs sharp; returns false without it.
 */
export async function shareCard(picture: string, out: string, title: string, facts: string): Promise<boolean> {
  let sharp: (typeof import('sharp'))['default'];
  try {
    sharp = (await import('sharp')).default;
  } catch {
    return false;
  }
  const W = 1200;
  const H = 630;
  const lines: string[] = [];
  let cur = '';
  for (const w of title.split(/\s+/)) {
    if ((cur + ' ' + w).trim().length > 34 && cur) {
      lines.push(cur);
      cur = w;
    } else cur = `${cur} ${w}`.trim();
  }
  if (cur) lines.push(cur);
  const shown = lines.slice(0, 3);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const top = H - 70 - shown.length * 62;
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0.35" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.82"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="url(#g)"/>
${shown.map((l, i) => `<text x="60" y="${top + i * 62}" font-family="Helvetica, Arial, sans-serif" font-size="54" font-weight="700" fill="#fff">${esc(l)}</text>`).join('\n')}
<text x="60" y="${H - 40}" font-family="Helvetica, Arial, sans-serif" font-size="26" fill="#e8e8e8">${esc(facts)}</text>
<text x="${W - 60}" y="${H - 40}" text-anchor="end" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#cfcfcf">making-of</text>
</svg>`;
  try {
    await sharp(picture).resize(W, H, { fit: 'cover' }).composite([{ input: Buffer.from(svg) }]).png().toFile(out);
    return true;
  } catch {
    return false;
  }
}

export interface RenderResult {
  dir: string;
  files: string[];
  warnings: string[];
  ssg?: SsgResult & { root: string };
}

/** Turn a verified draft into site/: a page, the Markdown, and only the media it uses. */
export async function renderPost(dir: string, o: RenderOptions): Promise<RenderResult> {
  const root = resolve(dir);
  const digest = readDigest(root);
  const report = verifyPost(root);
  if (!report.ok) throw new Error(`The draft does not pass verify (${report.errors.length} problem${report.errors.length === 1 ? '' : 's'}). Run: makingof verify ${dir}`);
  const warnings: string[] = [];
  let md = readFileSync(join(root, 'draft.md'), 'utf8').replace(/\r\n/g, '\n');
  md = md.replace(/^<!--\s*t\d+(?:[\s,]+t\d+)*\s*-->\s*$/gm, '').replace(/\n{3,}/g, '\n\n');

  const update = readUpdate(root);
  const allMedia = [...digest.media, ...(update?.media ?? [])];
  const byPath = new Map(allMedia.map((m) => [m.path, m]));
  const used = new Set<string>();
  md = md.replace(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/gm, (whole, alt: string, src: string, title?: string) => {
    used.add(src);
    const m = byPath.get(src);
    if (m?.poster) used.add(m.poster);
    if (m?.kind !== 'video') return whole;
    const cap = [title || alt, m.trimmed ? `(${trimLabel(m.trimmed)})` : ''].filter(Boolean).join(' ');
    return videoFigure(src, cap, m.poster);
  });

  if (o.disclosure !== false && !DISCLOSURE.test(md)) md = `${md.trimEnd()}\n\n---\n\n${disclosureOf(digest, o.credit !== false, o.prompts !== false)}\n`;
  if (o.disclosure === false) warnings.push('No disclosure: readers will not be told an AI drafted this. Communities that distrust AI writing take that worse than the drafting itself.');
  if (o.prompts !== false) md = `${md.trimEnd()}\n\n${receipts(digest)}\n`;
  const brackets = [...md.matchAll(/\[Author:[^\]]*\]/gi)].length;
  if (brackets) warnings.push(`${brackets} [Author: …] bracket${brackets === 1 ? ' is' : 's are'} still unfilled.`);

  const title = /^#\s+(.+)$/m.exec(md)?.[1].trim() ?? digest.session.title;
  const description = descriptionOf(md);
  const site = join(root, 'site');
  mkdirSync(join(site, 'media'), { recursive: true });
  for (const f of used) copyFileSync(join(root, f), join(site, f));
  const files: string[] = [...used].map((f) => join(site, f));
  const fm = frontmatterBlock({ title, description, date: digest.session.endedAt.slice(0, 10), generator: 'makingof' });
  writeFileSync(join(site, 'post.md'), `${fm}\n${md.replace(/<!--\s*\/?makingof:disclosure\s*-->\n?/g, '')}`);
  files.push(join(site, 'post.md'));
  if (o.format !== 'md') {
    // The post's own first picture is what a link preview shows.
    const firstPicture = [...used].map((u) => byPath.get(u)).find((m) => m && (m.kind === 'image' || m.poster));
    const picture = firstPicture ? (firstPicture.kind === 'image' ? firstPicture.path : firstPicture.poster) : undefined;
    let card = picture;
    if (picture) {
      const made = await shareCard(join(root, picture), join(site, 'card.png'), title, factsLine(update?.facts ?? digest.facts));
      if (made) {
        card = 'card.png';
        files.push(join(site, 'card.png'));
      } else warnings.push('No share card: sharp (the image library) is not installed, so link previews show the first picture as it is.');
    }
    // Brackets are highlighted after rendering: as HTML at the start of a
    // paragraph they would turn the whole paragraph into raw HTML.
    const body = markdownToHtml(md.replace(/<!--[\s\S]*?-->/g, '')).replace(/\[Author:([^\]]*)\]/gi, (m) => `<mark>${m}</mark>`);
    writeFileSync(join(site, 'index.html'), staticPage({ title, description, bodyHtml: body, url: o.siteUrl, image: card }));
    files.push(join(site, 'index.html'));
  }
  let ssg: RenderResult['ssg'];
  if (o.ssg) {
    const ssgRoot = resolve(o.siteRoot ?? join(site, o.ssg));
    // A site's layout prints the title from the front matter; the heading would repeat it.
    const body = md.replace(/<!--\s*\/?makingof:disclosure\s*-->\n?/g, '').replace(/^#\s+.+\n+/m, '');
    const r = writeSsg(o.ssg, ssgRoot, { slug: o.slug ?? slugOf(title), title, description, date: digest.facts.toDate ?? digest.session.endedAt.slice(0, 10), markdown: body, media: [...used], from: root }, o.force);
    ssg = { ...r, root: ssgRoot };
  }
  writeManifest(root, { ...(readManifest(root) ?? {}), rendered: { at: new Date().toISOString(), format: o.format } });
  return { dir: site, files, warnings, ssg };
}

// ---------------------------------------------------------------- accept, update, diff

export interface Manifest {
  accepted?: {
    version: number;
    at: string;
    sources: Digest['sources'];
    sections: Array<{ key: string; heading: string; text: string; hash: string }>;
  };
  rendered?: { at: string; format: string };
}

export function readManifest(dir: string): Manifest | undefined {
  const p = join(resolve(dir), 'post.makingof.json');
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as Manifest) : undefined;
}

function writeManifest(dir: string, m: Manifest): void {
  writeFileSync(join(resolve(dir), 'post.makingof.json'), `${JSON.stringify(m, null, 2)}\n`);
}

/** Record the draft as the version the author likes; keep a copy of it. */
export function acceptPost(dir: string): { version: number; path: string } {
  const root = resolve(dir);
  const report = verifyPost(root);
  if (!report.ok) throw new Error(`Only a draft that passes verify can be accepted (${report.errors.length} problem${report.errors.length === 1 ? '' : 's'}). Run: makingof verify ${dir}`);
  const md = readFileSync(join(root, 'draft.md'), 'utf8');
  const digest = readDigest(root);
  const update = readUpdate(root);
  const m = readManifest(root) ?? {};
  const version = (m.accepted?.version ?? 0) + 1;
  mkdirSync(join(root, 'versions'), { recursive: true });
  const path = join(root, 'versions', `${String(version).padStart(3, '0')}-${new Date().toISOString().slice(0, 10)}.md`);
  writeFileSync(path, md);
  writeManifest(root, {
    ...m,
    accepted: {
      version,
      at: new Date().toISOString(),
      sources: update?.sources ?? digest.sources,
      sections: sectionsOf(md).map((s) => ({ key: s.key, heading: s.heading, text: s.text, hash: hashOf(s.text) })),
    },
  });
  return { version, path };
}

export interface UpdateDigest {
  kind: 'makingof.update';
  createdAt: string;
  sinceVersion: number;
  sources: Digest['sources'];
  facts: StoryFacts;
  staleFacts: Array<{ key: string; old: number; now: number }>;
  turningPoints: TurningPoint[];
  turns: Digest['turns'];
  media: PreparedMedia[];
  nothingNew: boolean;
}

export function readUpdate(dir: string): UpdateDigest | undefined {
  const p = join(resolve(dir), 'update.json');
  return existsSync(p) ? (JSON.parse(readFileSync(p, 'utf8')) as UpdateDigest) : undefined;
}

/**
 * What happened after the accepted version: the new turning points, facts
 * whose values changed, and media made since. Written to update.json; the
 * corpus is refreshed so new quotes can be checked.
 */
export async function updatePost(dir: string, whole: Playback, o: { mediaDirs?: string[]; notes?: NoteEntry[]; notesRoot?: string; redact: (s: string) => string; clipSeconds?: number }): Promise<UpdateDigest> {
  const root = resolve(dir);
  const digest = readDigest(root);
  const m = readManifest(root);
  if (!m?.accepted) throw new Error(`Accept a version first, so the update knows what not to touch: makingof accept ${dir}`);
  const from = digest.scope?.fromChapter ?? whole.chapters[0]?.index ?? 1;
  // The same narrowing as `story`, so the dates (and every fact from them) cover the same part.
  const inScope = scopePlayback(whole, { from: String(from) });
  const high = m.accepted.sources.find((s) => s.sessionId === whole.session.id)?.lastChapter ?? 0;
  const turns = turnsOf(inScope);
  const scored = scoreTurns(turns);
  const facts = factsOf(inScope, turns, scored);
  const fresh = scored.filter((t) => t.chapter > high);
  const freshTurns = turns.filter((t) => t.chapters[0].index > high);
  const scanned = assignToTurns(scanMedia(o.mediaDirs ?? [], { notes: o.notes, notesRoot: o.notesRoot, redact: o.redact }), freshTurns);
  const spine = pickSpine(fresh, Math.max(2, Math.min(8, Math.round(Math.sqrt(fresh.length) * 1.1))));
  const known = new Set(digest.media.map((x) => x.id));
  const prepared = (await prepareMedia(chooseForTurns(scanned, spine.map((s) => s.id)), root, { clipSeconds: o.clipSeconds }))
    .map((x) => ({ ...x, id: known.has(x.id) ? `u${x.id}` : x.id }));
  const staleFacts: UpdateDigest['staleFacts'] = [];
  for (const [k, v] of Object.entries(facts)) {
    const old = (digest.facts as unknown as Record<string, unknown>)[k];
    if (typeof v === 'number' && typeof old === 'number' && v !== old) staleFacts.push({ key: k, old, now: v });
  }
  const last = inScope.chapters[inScope.chapters.length - 1];
  const upd: UpdateDigest = {
    kind: 'makingof.update',
    createdAt: new Date().toISOString(),
    sinceVersion: m.accepted.version,
    sources: [{ sessionId: whole.session.id, lastChapter: last.index, lastAt: last.endedAt }],
    facts,
    staleFacts,
    turningPoints: spine,
    turns: freshTurns.map((t) => ({ id: t.id, chapter: t.chapters[0].index, at: t.at, prompt: t.prompt })),
    media: prepared,
    nothingNew: fresh.length === 0 && staleFacts.length === 0,
  };
  // Turn ids are positions in the scope, so the old ones stay valid: the
  // accepted part of the session has not changed.
  writeFileSync(join(root, 'update.json'), `${JSON.stringify(upd, null, 2)}\n`);
  writeFileSync(join(root, 'corpus.txt'), `${corpusOf(inScope)}\n`);
  return upd;
}

export interface SectionDiff {
  key: string;
  heading: string;
  state: 'same' | 'changed' | 'new' | 'removed';
  lines?: string[];
}

/** What changed since the accepted version, section by section. */
export function diffPost(dir: string): SectionDiff[] {
  const root = resolve(dir);
  const accepted = readManifest(root)?.accepted;
  if (!accepted) throw new Error(`Nothing accepted yet: makingof accept ${dir}`);
  const now = sectionsOf(readFileSync(join(root, 'draft.md'), 'utf8'));
  const before = new Map(accepted.sections.map((s) => [s.key, s]));
  const out: SectionDiff[] = [];
  for (const s of now) {
    const a = before.get(s.key);
    if (!a) out.push({ key: s.key, heading: s.heading, state: 'new', lines: s.text.split('\n').map((l) => `+ ${l}`) });
    else if (hashOf(a.text) === hashOf(s.text)) out.push({ key: s.key, heading: s.heading, state: 'same' });
    else {
      const old = new Set(a.text.split('\n'));
      const cur = new Set(s.text.split('\n'));
      out.push({
        key: s.key,
        heading: s.heading,
        state: 'changed',
        lines: [...a.text.split('\n').filter((l) => !cur.has(l)).map((l) => `- ${l}`), ...s.text.split('\n').filter((l) => !old.has(l)).map((l) => `+ ${l}`)],
      });
    }
    before.delete(s.key);
  }
  for (const a of before.values()) out.push({ key: a.key, heading: a.heading, state: 'removed' });
  return out;
}

/** The versions kept by accept, oldest first. */
export function versionsOf(dir: string): string[] {
  const v = join(resolve(dir), 'versions');
  return existsSync(v) ? readdirSync(v).filter((f) => f.endsWith('.md')).sort() : [];
}
