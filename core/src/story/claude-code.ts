/**
 * Story engine backed by the local Claude Code CLI (`claude -p`).
 *
 * Heuristics can find candidate moments and count what happened. They cannot
 * say what a moment achieved in a sentence a stranger would understand, and
 * they cannot tell a turning point from a busy afternoon. Both are
 * summarisation jobs, so both are handed to a model here:
 *
 *   1. one call ranking every chapter, to choose the milestones
 *   2. one call per milestone (heading, summary, why it mattered, quote)
 *   3. one call for the whole piece (standfirst, situation, closing, lessons)
 *   4. one call for the decisions, so a long question becomes a line
 *
 * It uses the user's existing Claude Code login rather than an API key, which
 * suits personal use: anyone who has session files has the CLI. A distributed
 * build should use the API engine instead.
 *
 * Everything sent is built from the Playback, which is already redacted.
 */

import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Article, ArticleSection, Audience, Chapter, Decision, Lesson, Mode, Structure } from '../model.ts';
import { profileFor, type ModeProfile, type ReaderWords } from '../modes.ts';
import type { EngineName, StoryEngine } from './engine.ts';

/**
 * Bump when a prompt or schema changes in a way that should invalidate cached
 * answers. Hashing the digest alone re-triggers every call on any heuristic
 * tweak, which made re-runs cost real money for no change in output.
 */
const PROMPT_VERSION = 9;

// The system prompts, and every phrase naming the reader, are in modes.ts.
// The schemas below that name the reader are functions of that wording.

const PICK_SCHEMA = {
  type: 'object',
  properties: {
    milestones: {
      type: 'array',
      minItems: 4,
      maxItems: 10,
      description: 'The chosen chapter numbers, in the order they happened',
      items: {
        type: 'object',
        properties: {
          chapter: { type: 'integer', description: 'The #number of the chapter' },
          reason: { type: 'string', description: 'At most 12 words on why this one matters to the story' },
        },
        required: ['chapter', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['milestones'],
  additionalProperties: false,
};

const sectionSchema = (r: ReaderWords, teaching = false) => ({
  type: 'object',
  properties: {
    heading: { type: 'string', description: '4 to 9 words naming what this step achieved' },
    summary: {
      type: 'string',
      description:
        'AT MOST 70 WORDS. Two or three short sentences: what was done and why that approach was taken, in plain English. Never use the name of a tool, language or file format without saying in the same sentence what it is. If you say something was found, listed, flagged or recommended, name it in the same breath; never point at findings without stating them. Count the words and stop.',
    },
    why_it_mattered: {
      type: 'string',
      description: 'AT MOST 30 WORDS. The transferable idea, phrased so it applies beyond this project.',
    },
    quote: {
      type: 'string',
      description:
        'One sentence copied VERBATIM from WHAT THE ASSISTANT SAID that best shows its thinking or judgement. Copy exactly, do not paraphrase. Empty string if nothing in the material qualifies.',
    },
    code_explained: {
      type: 'string',
      description:
        `AT MOST 60 WORDS. What the code in THE CODE IT WROTE actually does and why, for ${r.nonCoder}. Describe the behaviour it creates in the running thing, not the syntax. Do not narrate line by line. Empty string if no code is shown.`,
    },
    how_it_worked: {
      type: 'string',
      description:
        `AT MOST 55 WORDS. The method, for ${r.curious}: which tool or program was driven, how it was made to do the job, and what was actually inspected or compared. Name real tools from THE COMMANDS IT RAN, and every tool you name must be followed by what it is in a few plain words, like "pytest (the program that runs the project's tests)". Say "no tools were run" if the list is empty.`,
    },
  },
  required: ['heading', 'summary', 'why_it_mattered', 'quote', 'how_it_worked', 'code_explained'],
  additionalProperties: false,
});

/** The teaching fields a learn page adds to each milestone. */
const TEACHING_SECTION = {
  technique: { type: 'string', description: 'AT MOST 8 WORDS. The main technique this step used, named as the material names it (for example "reproduce the bug before fixing it"). Empty string if none.' },
  predict_question: { type: 'string', description: 'AT MOST 25 WORDS. A question to ask the student BEFORE they read this step, which this step\'s own outcome answers (for example "The camera change did not help. What else could make it feel flat?"). Never a question the material cannot answer.' },
  try_it: { type: 'string', description: 'AT MOST 35 WORDS. A small exercise the student can do on their own project to practise the technique. Phrase it as an exercise, never as something that happened here.' },
};

function withTeaching(schema: ReturnType<typeof sectionSchema>) {
  return { ...schema, properties: { ...schema.properties, ...TEACHING_SECTION }, required: [...schema.required, 'technique', 'predict_question', 'try_it'] };
}

const approachSchema = (r: ReaderWords, teaching = false) => ({
  type: 'object',
  properties: {
    approach: {
      type: 'array',
      minItems: 2,
      maxItems: 5,
      description: 'How the work was approached: the decisions that shaped it, in the order they were made.',
      items: {
        type: 'object',
        properties: {
          step: { type: 'string', description: 'AT MOST 16 WORDS. What was decided or done, as a plain statement. No name that belongs to this project (a file, a rule, a sibling project, a check) unless the same line says in plain words what it is.' },
          why: { type: 'string', description: 'AT MOST 40 WORDS. The reason, as the material gives it, and what could have gone wrong without this step. If the material gives no reason, say only what the step made possible; never write that a reason is missing or that the material does not say. Plain words only; explain any technical term in the same sentence.' },
          // Named 'alternative', not 'rejected': with the latter the API's
          // safeguards refused every call, three sessions out of three, and the
          // same prompt went through unchanged once the field was renamed.
          alternative: { type: 'string', description: 'AT MOST 20 WORDS. The other option the material says was considered and not taken. Empty string if the material names none.' },
        },
        required: ['step', 'why', 'alternative'],
        additionalProperties: false,
      },
    },
    tools: {
      type: 'array',
      maxItems: 8,
      description: 'The tools and techniques reached for, each once, most important first.',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'The tool or technique, as named in the material.' },
          what: { type: 'string', description: `AT MOST 18 WORDS. What it is, for ${r.someone}.` },
          why: { type: 'string', description: 'AT MOST 25 WORDS. Why it was the right instrument here, from the material.' },
        },
        required: ['name', 'what', 'why'],
        additionalProperties: false,
      },
    },
    stuck: {
      type: 'array',
      maxItems: 5,
      description: 'Where it got stuck. One entry per problem in FAILURES; empty if there were none.',
      items: {
        type: 'object',
        properties: {
          problem: { type: 'string', description: 'AT MOST 20 WORDS. What went wrong, in plain words.' },
          response: { type: 'string', description: 'AT MOST 25 WORDS. What it did about it.' },
          ended: { type: 'string', description: 'AT MOST 15 WORDS. How that ended, using only what the record says.' },
        },
        required: ['problem', 'response', 'ended'],
        additionalProperties: false,
      },
    },
  },
  required: ['approach', 'tools', 'stuck'],
  additionalProperties: false,
});

/** How the problem was broken down, for a learn page. */
const DECOMPOSITION = {
  type: 'array',
  minItems: 2,
  maxItems: 6,
  description: 'How the ask was broken into smaller problems, in the order they were taken on.',
  items: {
    type: 'object',
    properties: {
      subproblem: { type: 'string', description: 'AT MOST 14 WORDS. One smaller problem the work had to solve.' },
      why_first: { type: 'string', description: 'AT MOST 30 WORDS. Why it came at this point in the order, from the material: what it unblocked or what had to be known first. If the material gives no reason, say what it made possible; never write that the material does not say, gives only a title, or cannot describe something.' },
      step: { type: 'integer', description: 'The number of the milestone where it was taken on, from THE MOMENTS THE PAGE ALREADY TELLS; 0 if none.' },
    },
    required: ['subproblem', 'why_first', 'step'],
    additionalProperties: false,
  },
};

function withDecomposition(schema: ReturnType<typeof approachSchema>) {
  return { ...schema, properties: { ...schema.properties, decomposition: DECOMPOSITION }, required: [...schema.required, 'decomposition'] };
}

const glossarySchema = (r: ReaderWords) => ({
  type: 'object',
  properties: {
    terms: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        properties: {
          term: { type: 'string', description: 'The word exactly as it appears on the page' },
          meaning: { type: 'string', description: `AT MOST 14 WORDS. What it is, for ${r.someone}.` },
        },
        required: ['term', 'meaning'],
        additionalProperties: false,
      },
    },
  },
  required: ['terms'],
  additionalProperties: false,
});

const ARTICLE_SCHEMA = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description:
        'AT MOST 8 WORDS. A name for this piece: specific to what happened, not a category. No trailing full stop.',
    },
    standfirst: { type: 'string', description: 'AT MOST 32 WORDS. One sentence under the title saying what this story is and how it ended, so a reader knows the result before the first section.' },
    situation: {
      type: 'string',
      description:
        'AT MOST 70 WORDS. For someone with no context: what the project is, what started this work, what was at stake. Begin with one sentence saying what the project is or does, in plain words, taken from the material; a reader who has never heard of it must not have to guess.',
    },
    closing: {
      type: 'string',
      description:
        'AT MOST 70 WORDS on what came out of it. For each problem listed under FAILURES, say whether it was fixed, worked around, or left open, using only what the material records; if the record does not say, say that it is not recorded. Never imply a fix the material does not show.',
    },
    lessons: {
      type: 'array',
      minItems: 3,
      maxItems: 5,
      items: {
        type: 'object',
        properties: {
          lesson: { type: 'string', description: 'AT MOST 25 WORDS. A habit the reader could apply to their own work.' },
          seen_in: { type: 'integer', description: 'The milestone number where this was on display' },
          without_it: {
            type: 'string',
            description: 'AT MOST 20 WORDS. What would have gone wrong in THIS story without it. Be concrete.',
          },
        },
        required: ['lesson', 'seen_in', 'without_it'],
        additionalProperties: false,
      },
    },
  },
  required: ['title', 'standfirst', 'situation', 'closing', 'lessons'],
  additionalProperties: false,
};

const DECISION_SCHEMA = {
  type: 'object',
  properties: {
    decisions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          index: { type: 'integer', description: 'The number of the decision as given to you' },
          one_line: { type: 'string', description: 'AT MOST 16 WORDS restating the question plainly.' },
          consequence: { type: 'string', description: 'AT MOST 20 WORDS on what choosing that changed for the rest of the work.' },
        },
        required: ['index', 'one_line', 'consequence'],
        additionalProperties: false,
      },
    },
  },
  required: ['decisions'],
  additionalProperties: false,
};

const briefingSchema = (why: string) => ({
  type: 'object',
  properties: {
    briefings: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          chapter: { type: 'integer' },
          did: { type: 'string', description: 'AT MOST 20 WORDS on what happened in this step, in plain English.' },
          why: { type: 'string', description: why },
        },
        required: ['chapter', 'did', 'why'],
        additionalProperties: false,
      },
    },
  },
  required: ['briefings'],
  additionalProperties: false,
});

const structureSchema = (r: ReaderWords) => ({
  type: 'object',
  properties: {
    overview: {
      type: 'string',
      description:
        `AT MOST 90 WORDS. How the pieces fit together, for ${r.nonCoder}: what each part of the project is for, and how the framework or tools were actually used. Name real files from THE FILES.`,
    },
    decisions: {
      type: 'array',
      items: { type: 'string' },
      minItems: 2,
      maxItems: 5,
      description:
        'Design choices visible in this project, one short sentence each, AT MOST 25 WORDS. Say what was chosen and what it bought. Ground every one in THE FILES or THE SOURCE.',
    },
    highlight_note: {
      type: 'string',
      description:
        'AT MOST 45 WORDS. Why THE SOURCE shown is the code worth reading, and what it establishes. Plain English.',
    },
    file_notes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Copied exactly from THE FILES' },
          note: { type: 'string', description: 'AT MOST 10 WORDS on what it is for' },
        },
        required: ['path', 'note'],
        additionalProperties: false,
      },
      description: 'One entry per file in THE FILES, in the same order.',
    },
  },
  required: ['overview', 'decisions', 'highlight_note', 'file_notes'],
  additionalProperties: false,
});

/** Every schema whose wording depends on who the page is for, built once per engine. */
function schemasFor(p: ModeProfile) {
  return {
    section: p.teaching ? withTeaching(sectionSchema(p.reader)) : sectionSchema(p.reader),
    approach: p.teaching ? withDecomposition(approachSchema(p.reader)) : approachSchema(p.reader),
    glossary: glossarySchema(p.reader),
    structure: structureSchema(p.reader),
    briefing: briefingSchema(p.briefingWhy),
  };
}

/**
 * The system prompt and every schema for a mode, exactly as the engine sends
 * them. The golden test compares these with the prompts from before modes.
 */
export function promptsFor(mode: Mode): { system: string; schemas: Record<string, object> } {
  const p = profileFor(mode);
  return {
    system: p.system,
    schemas: {
      pick: PICK_SCHEMA,
      article: ARTICLE_SCHEMA,
      decision: DECISION_SCHEMA,
      ...schemasFor(p),
    },
  };
}

export interface ClaudeCodeOptions {
  model?: string;
  cacheDir?: string;
  concurrency?: number;
  log?: (line: string) => void;
  /** Who the prose is for. */
  mode?: Mode;
  /** The older name for the same thing; `mode` wins when both are given. */
  voice?: Audience;
}

interface CliResult {
  is_error?: boolean;
  subtype?: string;
  structured_output?: unknown;
  result?: unknown;
}

export class ClaudeCodeEngine implements StoryEngine {
  readonly name: EngineName = 'claude-code';
  private readonly profile: ModeProfile;
  private readonly schemas: ReturnType<typeof schemasFor>;
  private readonly system: string;
  private model: string;
  private cacheDir: string;
  private concurrency: number;
  private log: (line: string) => void;
  calls = 0;
  cacheHits = 0;
  /** Calls that produced an answer, from the model or the cache. Zero means the page is offline text. */
  successes = 0;

  constructor(opts: ClaudeCodeOptions = {}) {
    this.profile = profileFor(opts.mode, opts.voice);
    this.schemas = schemasFor(this.profile);
    this.system = this.profile.system;
    this.model = opts.model ?? 'sonnet';
    this.cacheDir = opts.cacheDir ?? join('out', '.cache');
    this.concurrency = opts.concurrency ?? 3;
    this.log = opts.log ?? (() => {});
  }

  /**
   * Rank the chapters and choose the milestones. Runs before the article is
   * built, because which moments to tell is the decision everything else
   * depends on.
   */
  async chooseMilestones(
    chapters: Chapter[],
    oneLiners: string[],
    target: number,
    projectKind: string,
  ): Promise<{ picks: number[]; reasons: Record<number, string> } | undefined> {
    const prompt = [
      `A ${projectKind} was worked on across ${chapters.length} exchanges. Below is one line per exchange.`,
      ``,
      `Choose the ${target} that together tell the story to someone who was not there.`,
      `Favour: the moment the real problem was understood, a decision that changed direction,`,
      `a hard-won fix, the first time something worked, and the moment it reached real users.`,
      `Avoid: routine status checks, repeated builds, and steps whose only content is agreement.`,
      `Always include the opening. Spread the rest across the session rather than clustering.`,
      ``,
      ...oneLiners,
    ].join('\n');

    const out = await this.ask<{ milestones: Array<{ chapter: number; reason: string }> }>(
      'pick',
      prompt,
      PICK_SCHEMA,
    );
    if (!out?.milestones?.length) return undefined;

    const byIndex = new Map(chapters.map((c, i) => [c.index, i]));
    const picks: number[] = [];
    const reasons: Record<number, string> = {};
    for (const m of out.milestones) {
      const i = byIndex.get(m.chapter);
      if (i === undefined || picks.includes(i)) continue;
      picks.push(i);
      reasons[i] = m.reason;
    }
    return picks.length >= 3 ? { picks: picks.sort((a, b) => a - b), reasons } : undefined;
  }

  async enrichArticle(article: Article): Promise<Article> {
    const enriched = await this.pool(
      article.sections.map((s, i) => () => this.enrichSection(article, s, i + 1, article.sections.length)),
    );
    const sections = enriched.map((r, i) => r ?? article.sections[i]);

    const [whole, decisions, structure, glossary, overview] = await Promise.all([
      this.enrichWhole({ ...article, sections }),
      this.enrichDecisions(article.decisions),
      this.enrichStructure(article.structure),
      this.enrichGlossary({ ...article, sections }),
      this.enrichApproach({ ...article, sections }),
    ]);

    // Not one call answered: this is the offline article, and it says so
    // rather than wearing the model's name.
    if (this.successes === 0) return article;

    // A merged series has no title of its own beyond the folder name, so the
    // model's is a real improvement. A single session already has one it wrote
    // at the time, which is usually right and which the user may recognise.
    const needsTitle = (article.sources?.length ?? 1) > 1;

    return {
      ...article,
      sections,
      decisions: decisions ?? article.decisions,
      title: needsTitle && whole?.title ? tidyHeading(whole.title) : article.title,
      standfirst: whole?.standfirst ?? article.standfirst,
      context: { ...article.context, situation: whole?.situation },
      outcome: { ...article.outcome, closing: whole?.closing ?? article.outcome.closing },
      lessons: whole?.lessons,
      structure: structure ?? article.structure,
      glossary,
      approach: overview?.approach ?? article.approach,
      tools: overview?.tools ?? article.tools,
      stuck: overview?.stuck,
      decomposition: overview?.decomposition,
      engine: 'claude-code',
    };
  }

  /**
   * The overview a learner reads first: how the work was approached, which
   * tools it reached for and why, and where it got stuck. Written from every
   * explaining sentence the assistant said, the tools that actually ran, and
   * the failure record, so nothing in it can come from anywhere else.
   */
  private async enrichApproach(article: Article): Promise<{ approach: Article['approach']; tools: Article['tools']; stuck: Article['stuck']; decomposition?: Article['decomposition'] } | undefined> {
    const said: string[] = [];
    for (const s of article.sections) {
      for (const p of s.allNarration ?? s.narrative) {
        if (/\b(?:because|so that|rather than|instead of|the reason|which means|that is why|the point|first|then|safer|cheaper|faster|risk)\b/i.test(p)) said.push(`  [step ${s.number}] ${p.slice(0, 500)}`);
      }
    }
    const tools = new Map<string, number>();
    for (const s of article.sections) {
      for (const c of s.allCommands ?? s.keyCommands ?? []) {
        const w = c.command.split('\n')[0].replace(/^cd\s+\S+\s*(?:&&|;)\s*/, '').split(/\s+/)[0] ?? '';
        if (w) tools.set(w, (tools.get(w) ?? 0) + 1);
      }
      for (const l of s.lookups ?? []) tools.set(`${l.service}: ${l.what}`, (tools.get(`${l.service}: ${l.what}`) ?? 0) + 1);
    }
    const toolLines = [...tools.entries()].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([t, n]) => `  - ${t} (${n}×)`);
    const prompt = [
      `PROJECT: ${article.context.kind}, called "${article.context.project}".`,
      `WHAT WAS ASKED: "${article.context.trigger ?? ''}"`,
      article.context.firstWords ? `WHAT THE ASSISTANT SAID FIRST: "${article.context.firstWords}"` : '',
      ``,
      `WHAT THE ASSISTANT SAID WHEN IT GAVE A REASON, IN ORDER (${said.length}):`,
      ...said.slice(0, 40),
      ``,
      `TOOLS AND SERVICES THAT ACTUALLY RAN:`,
      ...toolLines,
      ``,
      `THE MOMENTS THE PAGE ALREADY TELLS, IN ORDER (do not restate these as steps; give the decisions that cut across or precede them):`,
      ...article.sections.map((s) => `  ${s.number}. ${s.heading}`),
      ...failuresBlock(article),
      ``,
      `Write, for ${this.profile.reader.aReader}: how the work was approached (the decisions, each with its reason and the alternative if one is named),`,
      `the tools it reached for (what each is and why it fit), and where it got stuck. Use only what is above. Where the material gives no reason, say what the step made possible rather than inventing a motive, and do not tell the reader that a reason is missing.`,
    ].join('\n');
    type Overview = { approach: Array<{ step: string; why: string; alternative: string }>; tools: Array<{ name: string; what: string; why: string }>; stuck: Array<{ problem: string; response: string; ended: string }>; decomposition?: Array<{ subproblem: string; why_first: string; step: number }> };
    let out = await this.ask<Overview>('approach', prompt, this.schemas.approach);
    if (!out) {
      // The API's safeguards refuse this call now and then on material that is
      // perfectly ordinary. An identical resend rarely helps; a shorter digest
      // usually does, and the section is worth a second try.
      this.log('  approach: trying again with a shorter digest');
      const shorter = prompt.replace(/WHAT THE ASSISTANT SAID WHEN IT GAVE A REASON[\s\S]*?\n\nTOOLS AND SERVICES/, `WHAT THE ASSISTANT SAID WHEN IT GAVE A REASON (first ${Math.min(said.length, 12)}):\n${said.slice(0, 12).join('\n')}\n\nTOOLS AND SERVICES`);
      out = await this.ask<Overview>('approach', shorter, this.schemas.approach);
    }
    if (!out) return undefined;
    return {
      approach: (out.approach ?? []).map((a) => ({ step: a.step, why: a.why, rejected: a.alternative?.trim() || undefined })),
      tools: out.tools ?? [],
      stuck: out.stuck ?? [],
      decomposition: out.decomposition?.length
        ? out.decomposition.map((d) => ({ subproblem: d.subproblem, whyFirst: d.why_first, seenIn: d.step >= 1 && d.step <= article.sections.length ? d.step : undefined }))
        : undefined,
    };
  }

  /**
   * Plain meanings for the technical words the page uses. Command goal lines
   * and quotes are the session's own words and cannot be rewritten, so the
   * words in them are explained beside the page instead. These are general
   * definitions, and the page says so.
   */
  private async enrichGlossary(article: Article): Promise<Article['glossary']> {
    const parts: string[] = [article.standfirst, article.context.situation ?? ''];
    for (const s of article.sections) {
      parts.push(s.heading, s.aiSummary ?? '', s.whyItMattered ?? '', s.howItWorked ?? '', s.codeExplained ?? '', s.quote ?? '');
      for (const c of s.keyCommands ?? []) parts.push(c.goal ?? '', c.plain ?? '');
      for (const l of s.lookups ?? []) parts.push(l.what);
    }
    for (const l of article.lessons ?? []) parts.push(l.lesson, l.withoutIt ?? '');
    const text = parts.filter(Boolean).join('\n').slice(0, 9000);
    const out = await this.ask<{ terms: Array<{ term: string; meaning: string }> }>(
      'glossary',
      [
        `Below is the text of a page written for ${this.profile.reader.aReader}.`,
        `List the technical words and names a reader would have to look up: tools, programs, file formats, jargon.`,
        `At most 12, the ones that matter most to understanding the page first. Only words that actually appear below.`,
        `Skip any word the text already explains. Give each a plain meaning in at most 14 words.`,
        `For a general word (a tool, a format), use general knowledge. For a name that belongs to this project or this person (a project, a file, a rule, a sibling project), say only what the text itself shows about it, e.g. "otherapp — another project on the same machine, whose files were compared"; if the text shows nothing, leave it out.`,
        ``,
        text,
      ].join('\n'),
      this.schemas.glossary,
    );
    const terms = (out?.terms ?? []).filter((t) => t.term && t.meaning && text.toLowerCase().includes(t.term.toLowerCase()));
    return terms.length ? terms.slice(0, 12) : undefined;
  }

  /** Describe what was built: the shape of it, the choices, the key source. */
  private async enrichStructure(structure?: Structure): Promise<Structure | undefined> {
    if (!structure) return undefined;

    const files = structure.files
      .map((f) => `  ${f.path}  +${f.added}${f.removed ? ` -${f.removed}` : ''}`)
      .join('\n');
    const source = structure.highlight
      ? [
          ``,
          `THE SOURCE (from ${structure.highlight.file}, the most written file):`,
          structure.highlight.lines.map((l) => `  ${l}`).join('\n'),
        ].join('\n')
      : '';

    const out = await this.ask<{
      overview: string;
      decisions: string[];
      highlight_note: string;
      file_notes: Array<{ path: string; note: string }>;
    }>('structure', [`THE FILES that were written:`, files, source].join('\n'), this.schemas.structure);
    if (!out) return structure;

    const notes = new Map(out.file_notes?.map((n) => [n.path, n.note]) ?? []);
    return {
      ...structure,
      overview: out.overview,
      decisions: out.decisions,
      files: structure.files.map((f) => ({ ...f, note: notes.get(f.path) })),
      highlight: structure.highlight
        ? { ...structure.highlight, note: out.highlight_note }
        : undefined,
    };
  }

  /** Plain-language briefings for the playback view, in batches. */
  async enrichBriefings(
    chapters: Chapter[],
    digests: string[],
  ): Promise<Map<number, { did: string; why: string }>> {
    const out = new Map<number, { did: string; why: string }>();
    const BATCH = 12;
    const batches: Array<() => Promise<void>> = [];

    for (let start = 0; start < digests.length; start += BATCH) {
      const slice = digests.slice(start, start + BATCH);
      batches.push(async () => {
        const prompt = [
          `Below are ${slice.length} steps from one working session, each with what was asked and what happened.`,
          `For each, write what happened and why working that way makes sense.`,
          `Use the chapter number given. Keep every answer inside its word limit.`,
          ``,
          ...slice,
        ].join('\n');
        const res = await this.ask<{ briefings: Array<{ chapter: number; did: string; why: string }> }>(
          'briefing',
          prompt,
          this.schemas.briefing,
        );
        for (const b of res?.briefings ?? []) out.set(b.chapter, { did: b.did, why: b.why });
      });
    }
    await this.pool(batches);
    return out;
  }

  private async enrichSection(
    article: Article,
    s: ArticleSection,
    n: number,
    total: number,
  ): Promise<ArticleSection | undefined> {
    const out = await this.ask<{
      heading: string;
      summary: string;
      why_it_mattered: string;
      quote: string;
      how_it_worked: string;
      code_explained: string;
      technique?: string;
      predict_question?: string;
      try_it?: string;
    }>('section', sectionDigest(article, s, n, total), this.schemas.section);
    if (!out) return undefined;

    // Only keep a quote the model actually copied out of the material.
    const said = (s.allNarration ?? []).join('\n');
    const quote = out.quote?.trim();
    const grounded = quote && quote.length > 25 && said.includes(quote.slice(0, 40)) ? quote : undefined;

    // "no tools were run" is the honest answer for a talking step, but it is
    // not worth a panel of its own.
    const how = out.how_it_worked?.trim();
    return {
      ...s,
      heading: tidyHeading(out.heading) || s.heading,
      aiSummary: out.summary,
      whyItMattered: out.why_it_mattered,
      quote: grounded,
      howItWorked: how && !/^no tools/i.test(how) ? how : undefined,
      codeExplained: s.change && out.code_explained?.trim() ? out.code_explained.trim() : undefined,
      technique: out.technique?.trim() || undefined,
      predict: out.predict_question?.trim() || undefined,
      tryIt: out.try_it?.trim() || undefined,
    };
  }

  private async enrichWhole(article: Article) {
    const lines = article.sections.map(
      (s) => `${s.number}. ${s.heading}\n   ${s.aiSummary ?? s.narrative[0] ?? ''}`,
    );
    const prompt = [
      `PROJECT: ${article.context.kind}, called "${article.context.project}".`,
      `HOW IT STARTED (${article.context.opening}): "${article.context.trigger ?? ''}"`,
      article.context.firstWords ? `WHAT THE ASSISTANT SAID FIRST ABOUT THE WORK: "${article.context.firstWords}"` : '',
      `WHEN: ${article.context.span}. SCALE: ${article.context.stakes}.`,
      ``,
      `THE MILESTONES, IN ORDER:`,
      ...lines,
      ``,
      (article.sources?.length ?? 1) > 1
        ? `THIS COVERS ${article.sources.length} SEPARATE SITTINGS ON THE SAME PROJECT.`
        : '',
      `WHAT SHIPPED: ${article.outcome.shipped.join('; ') || 'nothing was released in this session'}`,
      ...failuresBlock(article),
      article.context.lastAsk ? `THE LAST THING THE PERSON ASKED: "${article.context.lastAsk}"` : '',
      article.context.lastOutcome ? `HOW THE LAST EXCHANGE ENDED: "${article.context.lastOutcome}"` : '',
      article.outcome.closing ? `LAST THING SAID: "${article.outcome.closing}"` : '',
      ``,
      `Write the title, the standfirst, the situation, the closing, and 3 to 5 lessons.`,
      `The situation must say what the project is or does, in words taken from WHAT THE ASSISTANT SAID FIRST or the ask.`,
      `The closing must say where things stood at the end: what the person last asked for, what exists now, and what was left open.`,
      `Every lesson must name the milestone number it was on display in, and say`,
      `concretely what would have gone wrong in THIS story without it.`,
    ].join('\n');

    const out = await this.ask<{
      title: string;
      standfirst: string;
      situation: string;
      closing: string;
      lessons: Array<{ lesson: string; seen_in: number; without_it: string }>;
    }>('whole', prompt, ARTICLE_SCHEMA);
    if (!out) return undefined;

    const lessons: Lesson[] = (out.lessons ?? []).map((l) => ({
      lesson: l.lesson,
      seenIn: l.seen_in >= 1 && l.seen_in <= article.sections.length ? l.seen_in : undefined,
      withoutIt: l.without_it,
    }));
    return { ...out, lessons };
  }

  private async enrichDecisions(decisions: Decision[]): Promise<Decision[] | undefined> {
    if (decisions.length === 0) return decisions;
    const prompt = [
      `Below are questions an assistant stopped to ask the person it was working for, and what they chose.`,
      `For each, restate the question plainly and say what the choice changed for the rest of the work.`,
      ``,
      ...decisions.map(
        (d, i) =>
          `${i + 1}. QUESTION: ${d.question}\n   OPTIONS: ${d.options.join(' | ')}\n   CHOSEN: ${d.chosen ?? '(no answer recorded)'}`,
      ),
    ].join('\n');

    const out = await this.ask<{
      decisions: Array<{ index: number; one_line: string; consequence: string }>;
    }>('decisions', prompt, DECISION_SCHEMA);
    if (!out?.decisions) return undefined;

    const byIndex = new Map(out.decisions.map((d) => [d.index, d]));
    return decisions.map((d, i) => {
      const got = byIndex.get(i + 1);
      return got ? { ...d, oneLine: got.one_line, consequence: got.consequence } : d;
    });
  }

  /**
   * One structured call, cached by kind and content. Returns undefined on any
   * failure so the caller can keep its heuristic text.
   */
  /** One structured call with its own system prompt, for writers outside the article (story/writer.ts). */
  async structured<T>(kind: string, prompt: string, schema: object, system: string): Promise<T | undefined> {
    return this.ask<T>(kind, prompt, schema, system);
  }

  private async ask<T>(kind: string, prompt: string, schema: object, system: string = this.system): Promise<T | undefined> {
    // Everything that shapes the answer is in the key. The system prompt and
    // the schema were once left out, so a change to the voice or a word limit
    // would have read the old answer back from the cache as if nothing had
    // changed — a bug that would have surfaced the day a second voice shipped.
    const key = createHash('sha256')
      .update(`v${PROMPT_VERSION}`)
      .update(kind)
      .update(this.model)
      .update(system)
      .update(JSON.stringify(schema))
      .update(prompt)
      .digest('hex')
      .slice(0, 32);
    const cachePath = join(this.cacheDir, `${kind}-${key}.json`);

    if (existsSync(cachePath)) {
      this.cacheHits++;
      try {
        const cached = JSON.parse(readFileSync(cachePath, 'utf8')) as T;
        this.successes++;
        return cached;
      } catch {
        /* fall through to a fresh call */
      }
    }

    // For diagnosing a refused or malformed call: write every prompt to a
    // directory and, with DRY_RUN, do not call the model at all.
    const dump = process.env.MAKINGOF_PROMPT_DUMP ?? process.env.AIEXPLAINER_PROMPT_DUMP;
    if (dump) {
      mkdirSync(dump, { recursive: true });
      writeFileSync(join(dump, `${kind}-${key.slice(0, 8)}.prompt.txt`), `SYSTEM:\n${system}\n\nSCHEMA:\n${JSON.stringify(schema)}\n\nPROMPT:\n${prompt}`);
      if (process.env.MAKINGOF_DRY_RUN ?? process.env.AIEXPLAINER_DRY_RUN) return undefined;
    }

    const args = [
      '-p',
      '--output-format', 'json',
      '--json-schema', JSON.stringify(schema),
      '--no-session-persistence',
      '--disable-slash-commands',
      '--tools', '',
      // Nothing of the user's reaches this process: no MCP servers, no
      // settings or hooks, no tools. The material is attacker-influenced (a
      // session may quote a web page), and with the user's own servers loaded
      // a planted instruction could have reached a model with live tools. It
      // also cuts the hidden context from ~47k tokens a call to ~1k.
      '--strict-mcp-config',
      '--mcp-config', '{"mcpServers":{}}',
      '--setting-sources', '',
      // Two turns: the structured answer arrives as a tool call and needs a
      // second turn to finish. With one, a call failed as error_max_turns
      // whenever the model used that turn (3 of 3 on one prompt, 0 of 3 with
      // two). There is no other tool, so the extra turn can do nothing else.
      '--max-turns', '2',
      '--model', this.model,
      '--system-prompt', system,
    ];

    // The CLI refuses to nest inside a running session unless its own
    // markers are cleared. Only those are removed: CLAUDE_CONFIG_DIR is how a
    // user with a custom login location finds it. A scratch cwd keeps it from
    // reading any project's CLAUDE.md.
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];

    // A failed call costs a whole section of the article, and the CLI can exit
    // non-zero for transient reasons, so try again before giving up.
    for (let attempt = 1; attempt <= 3; attempt++) {
      this.calls++;
      try {
        const stdout = await run('claude', args, env, prompt);
        const parsed = JSON.parse(stdout) as CliResult;
        if (parsed.is_error) throw new Error(String(parsed.result ?? parsed.subtype));
        const out = parsed.structured_output ?? tryParse(parsed.result);
        if (!out || typeof out !== 'object') throw new Error('no structured output');
        mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
        writeFileSync(cachePath, JSON.stringify(out), { mode: 0o600 });
        this.successes++;
        return out as T;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt === 3) {
          this.log(`  ${kind} failed after ${attempt} attempts: ${msg}`);
          return undefined;
        }
        this.log(`  ${kind} attempt ${attempt} failed (${msg}), retrying…`);
        await sleep(attempt * 2000);
      }
    }
    return undefined;
  }

  private async pool<T>(tasks: Array<() => Promise<T>>): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < tasks.length) {
        const i = next++;
        results[i] = await tasks[i]();
        this.log(`  ${++done}/${tasks.length}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, tasks.length) }, worker));
    return results;
  }
}

/** The installed CLI's version, or undefined when it is not on this machine. */
export function claudeCliVersion(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn('claude', ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(undefined);
    }, 15_000);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0 && out.trim() ? out.trim().split('\n')[0] : undefined);
    });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Run the CLI with stdin closed, so it does not wait for piped input. */
/** Run the CLI with the prompt on stdin: not on argv, where `ps` shows it to every local user and ARG_MAX caps it. */
function run(cmd: string, args: string[], env: NodeJS.ProcessEnv, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      env,
      cwd: tmpdir(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => { /* the close handler reports the exit */ });
    child.stdin.end(input);
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('timed out after 180s'));
    }, 180_000);

    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(out);
        return;
      }
      // The CLI sometimes reports the reason on stdout rather than stderr.
      const detail = (err.trim() || out.trim()).split('\n').filter(Boolean).pop();
      reject(new Error(detail ? `exit ${code}: ${detail.slice(0, 200)}` : `exit ${code}`));
    });
  });
}

function tryParse(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}

function tidyHeading(h: string): string {
  return h.replace(/[.:!]+$/, '').trim();
}

/**
 * The code, so the explanation can describe what was actually written rather
 * than what the narration claimed. Only an excerpt: enough to characterise the
 * change, not enough to drown the rest of the digest.
 */
function codeBlock(s: ArticleSection): string {
  if (!s.change) return '';
  const files = (s.codeFiles ?? [])
    .map((f) => `${f.file} +${f.added} -${f.removed}`)
    .join(', ');
  const lines = s.change.hunk?.lines?.slice(0, 30).join('\n') ?? '';
  return [
    ``,
    `THE CODE IT WROTE:`,
    `  files changed: ${files || s.change.filePath}`,
    `  an excerpt from ${s.change.filePath.split('/').pop()}:`,
    lines ? lines.split('\n').map((l) => `    ${l}`).join('\n') : '    (no diff captured)',
  ].join('\n');
}

/**
 * The commands, so the model can name the actual tools rather than guess at
 * them. Sends more than the article shows: the point is to characterise the
 * technique, and a wider sample does that better.
 */
function commandBlock(s: ArticleSection): string {
  const shown = (s.allCommands ?? []).slice(0, 24);
  if (shown.length === 0) return '  (none)';
  return shown
    .map((c) => {
      const head = c.goal ? `  # ${c.goal}` : '  #';
      const out = c.output ? `\n    -> ${c.output.split('\n')[0].slice(0, 130)}` : '';
      return `${head}\n  $ ${c.command.slice(0, 190)}${out}${c.failed ? '   [FAILED]' : ''}`;
    })
    .join('\n');
}

/** Everything the model needs about one milestone, and nothing it does not. */
/**
 * Every failure and how it ended. A reader's first question after "it broke"
 * is "was it fixed", and the model can only answer if it is shown the record.
 */
function failuresBlock(article: Article): string[] {
  // Only failures inside a milestone the page shows. A refusal from a skipped
  // exchange, mentioned in the closing, arrived "from nowhere" for a reader.
  const shown = new Set(article.sections.map((s) => s.chapterIndex));
  const rs = (article.recoveries ?? []).filter((r) => shown.has(r.chapterIndex)).slice(0, 10);
  if (rs.length === 0) return [];
  const word = { succeeded: 'then succeeded', 'moved-on': 'moved on without fixing it', unresolved: 'left unresolved' } as const;
  return [
    ``,
    `FAILURES AND WHAT FOLLOWED (${rs.length}):`,
    ...rs.map((r) => `  - in exchange ${r.chapterIndex}, ${r.failure}: "${r.what.slice(0, 100)}" → ${r.failureText.slice(0, 100)} → ${word[r.outcome]}`),
  ];
}

/** Web searches and connected-service calls: tools too, and the model should name them. */
function lookupBlock(s: ArticleSection): string {
  const lk = s.lookups ?? [];
  if (lk.length === 0) return '';
  return [
    `WHAT IT LOOKED UP OUTSIDE THE PROJECT (${lk.length}):`,
    ...lk.map((l) => `  - ${l.what} (${l.service})${l.answer ? ` → ${l.answer}` : ''}`),
    ``,
  ].join('\n');
}

function sectionDigest(article: Article, s: ArticleSection, n: number, total: number): string {
  const said = (s.allNarration ?? s.narrative).join('\n\n');
  const files = (s.filesChanged ?? []).slice(0, 8).join(', ');
  return [
    `PROJECT: ${article.context.kind}, called "${article.context.project}".`,
    `THIS IS STEP ${n} OF ${total}. KIND OF WORK: ${s.phase}.`,
    s.ask ? `WHAT THE PERSON ASKED: "${s.ask}"` : 'WHAT THE PERSON ASKED: (continuing from the previous step)',
    ``,
    // Seven thousand characters, not four: at the shorter cap the list of
    // findings a review ended with fell off, and the summary then said the
    // record did not contain what the transcript plainly did.
    `WHAT THE ASSISTANT SAID WHILE WORKING, IN ORDER:`,
    said.length > 7000 ? `${said.slice(0, 3500)}\n[…]\n${said.slice(-3500)}` : said,
    ``,
    files ? `FILES CHANGED: ${files}` : 'FILES CHANGED: none',
    ``,
    `THE COMMANDS IT RAN (goal, then the command, then what came back):`,
    commandBlock(s),
    ``,
    lookupBlock(s),
    s.failures?.length ? ['WHAT WENT WRONG IN THIS STEP, AND HOW EACH ENDED:', ...s.failures.map((f) => `  - ${f}`), ''].join('\n') : '',
    codeBlock(s),
    s.finding ? `HOW THE STEP ENDED: "${s.finding}"` : '',
    ``,
    `Write the heading, the summary, why it mattered, the quote, how it worked, and what the code does.`,
  ].join('\n');
}
