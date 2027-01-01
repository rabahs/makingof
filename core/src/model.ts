/**
 * The playback model: what a session becomes after parsing, redaction,
 * filtering and story building. This is the contract the viewer renders and
 * the future desktop app consumes.
 */

export type BeatKind =
  | 'human'
  | 'narration'
  | 'command'
  | 'read'
  | 'edit'
  | 'write'
  | 'screenshot'
  | 'question'
  | 'deliverable'
  | 'error'
  | 'compaction'
  | 'background'
  /** Asked something outside the project: the web, or a connected service. */
  | 'lookup';

export type Phase = 'investigate' | 'implement' | 'verify' | 'deliver' | 'discuss';

/** What a single command was for, in plain terms. */
export type Intent =
  | 'search' | 'read' | 'inspect' | 'run'
  | 'build' | 'verify' | 'change' | 'ship' | 'other';

/** A shell command rewritten for someone who has never used a terminal. */
export interface Explanation {
  headline: string;
  intent: Intent;
  /** How many chained steps the one command actually ran. */
  steps?: number;
  looped?: boolean;
}

export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

export interface BeatTool {
  name: string;
  /** Human-readable headline: Bash `description`, or a derived label. */
  description?: string;
  /** The salient part of the input (the command, the file path, the query). */
  detail?: string;
  /** Lines of the command not shown, so a viewer can say what it is hiding. */
  detailOmitted?: number;
  resultPreview?: string;
  isError?: boolean;
  durationMs?: number;
  truncated?: boolean;
  /** The harness refused it. The preview is our one sentence, never the harness's own text. */
  refused?: boolean;
}

export interface BeatEdit {
  filePath: string;
  hunks: PatchHunk[];
  added: number;
  removed: number;
  /** True for Write of a brand-new file. */
  created?: boolean;
}

export interface BeatImage {
  mediaType: string;
  /** base64, already downscaled when the build embeds it. */
  data: string;
  width?: number;
  height?: number;
}

export interface BeatQuestion {
  question: string;
  header?: string;
  options: Array<{ label: string; description?: string }>;
  chosen?: string;
}

/** What a lookup asked, and of whom, in words a reader can use. */
export interface BeatLookup {
  /** "the web", or the connected service's name. */
  service: string;
  /** The query, the host, or the action, plainly. */
  what: string;
}

export interface Beat {
  id: string;
  ts: string;
  kind: BeatKind;
  text?: string;
  tool?: BeatTool;
  edit?: BeatEdit;
  image?: BeatImage;
  question?: BeatQuestion;
  lookup?: BeatLookup;
  /** Files read, when several Reads were collapsed into one beat. */
  files?: string[];
  /** Set by story heuristics: this beat is part of a retry/struggle run. */
  struggle?: boolean;
  /** Plain-English reading of a command, for non-technical viewers. */
  explain?: Explanation;
  /** Why this step follows the last, as a fact about how Claude Code works. */
  move?: Move;
  /** How many identical consecutive runs this card stands for. */
  repeated?: number;
  /** Timing for the terminal replay: typing is invented, the wait is real. */
  cast?: { typeMs: number; waitMs: number; waitLabel?: string; failed?: boolean };
}

export interface ChapterSummary {
  filesTouched: string[];
  commandsRun: number;
  /** Web searches, fetches and connected-service calls. Not commands. */
  lookups: number;
  edits: number;
  screenshots: number;
  questionsAsked: number;
  errors: number;
}

/** A habit worth copying, spotted in the shape of what happened. */
export interface TeachingMoment {
  id: string;
  /** Short name of the habit, e.g. "Looked before changing". */
  label: string;
  /** One transferable sentence: why this is the right move in general. */
  lesson: string;
  /** The beat this habit is anchored to, so the viewer can place it. */
  beatId?: string;
}

/** The older name for who a page is for; see Mode, which replaces it. */
export type Audience = 'reader' | 'student';

/**
 * Who a page is written for. The profiles live in modes.ts; `reader` is the
 * overview and `student` is learn.
 */
export type Mode = 'overview' | 'learn' | 'deep';

/**
 * A reader has never programmed and wants the story; the terminal is a
 * distraction. A student can read code and wants the method; the terminal is
 * the point, and every move gets its reason.
 */
export interface PlaybackView {
  audience: Audience;
  /** Show the real commands without a click. */
  terminal: boolean;
  /** Always show the plain-English line, even when it repeats. */
  captions: boolean;
  /** Show each beat's move. */
  annotations: boolean;
  /** Open with the primer on how Claude Code works. */
  primer: boolean;
}

export type MoveKind =
  | 'search-then-read' | 'read-then-edit' | 'edit-then-run'
  | 'retry' | 'look-closer'
  | 'dry-run' | 'for-real' | 'verify-after'
  | 'built-a-tool' | 'looked-at-it'
  | 'compaction' | 'delegated' | 'asked'
  | 'refused' | 'failed' | 'timed-out' | 'session-error';

/**
 * One step explained by the protocol reason it follows the last.
 *
 * A move is not a reading of the session's intent. Its text is fixed per kind
 * and states how the tool loop works — an Edit needs the exact current text,
 * a refusal comes back as a tool result — which is true of every session.
 */
export interface Move {
  kind: MoveKind;
  /** Short chip text, e.g. "Retry". */
  label: string;
  /** The fixed sentence. Absent once the session's budget for this kind is spent. */
  note?: string;
  /** The earlier beat this one answers: the search, the error, the dry run. */
  from?: string;
}

export type FailureClass = 'command' | 'timed-out' | 'refused' | 'session';

/**
 * One thing that went wrong and what happened next. Every string here is
 * selected from the beats — the command's own description, the first line of
 * what it returned, the first sentence the model said afterwards — with only
 * the class and the outcome as fixed vocabulary.
 */
export interface Recovery {
  id: string;
  chapterIndex: number;
  failedBeatId: string;
  /** What was being attempted, in the command's own words. */
  what: string;
  failure: FailureClass;
  /** The first line of what came back. */
  failureText: string;
  /** The first sentence the model said next, verbatim. */
  said?: string;
  /** What it did next, at most six steps. */
  steps: Array<{ beatId: string; what: string; move?: MoveKind }>;
  /** A file it changed inside the run. */
  changed?: { file: string; added: number; removed: number };
  resolvedBeatId?: string;
  outcome: 'succeeded' | 'moved-on' | 'unresolved';
}

/** A plain-language framing of a chapter, for a non-technical viewer. */
export interface Briefing {
  /** What was asked, in one line. */
  asked: string;
  /** What Claude actually did, counted in plain terms. */
  did: string;
  /** Why this is a sensible way to work. */
  why: string;
}

export interface Chapter {
  id: string;
  index: number;
  title: string;
  phase: Phase;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  /** The human prompt that opened the chapter (absent for a synthetic opener). */
  prompt?: string;
  /** The model's own closing statement for this chapter. */
  outcome?: string;
  beats: Beat[];
  summary: ChapterSummary;
  struggle?: boolean;
  briefing: Briefing;
  moments: TeachingMoment[];
  /** Set when one long autonomous run was cut into several chapters. */
  part?: number;
  parts?: number;
  /** Set when several sessions were merged into one story. */
  sourceSessionId?: string;
  sourceSessionTitle?: string;
  /** Filled by a model-backed story engine; undefined for heuristics. */
  aiSummary?: string;
  /** Where this chapter went wrong, and what it did next. */
  recoveries?: Recovery[];
}

export interface SessionTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface SessionMeta {
  id: string;
  title: string;
  /** Decoded project path, e.g. /Users/x/dev/foo */
  project: string;
  projectName: string;
  cwd?: string;
  gitBranch?: string;
  entrypoint?: string;
  models: string[];
  claudeVersions: string[];
  /**
   * The session was still being added to when this was built.
   *
   * Session files are live: building one twice, an hour apart, gave 87 chapters
   * and then 119. A reader deserves to know they are holding a snapshot of work
   * in progress rather than a finished story.
   */
  stillOpen?: boolean;
  /** Minutes between the last recorded step and the build. */
  ageMinutes?: number;
  /** Records in the source file when this was built, for staleness checks. */
  sourceRecords?: number;
  startedAt: string;
  endedAt: string;
  /** End minus start. */
  wallClockMs: number;
  /** Sum of gaps under the idle threshold: time actually spent working. */
  activeMs: number;
  tokens: SessionTokens;
  sourceFile: string;
  sourceBytes: number;
  /** Sub-agent transcripts stored beside this session, not yet replayed. */
  subagentCount: number;
}

export interface RedactionEntry {
  rule: string;
  placeholder: string;
  count: number;
  /** Truncated sample of what was replaced, for the local report only. */
  sample?: string;
}

export interface ParseStats {
  lines: number;
  parsed: number;
  unparseable: number;
  skippedTypes: Record<string, number>;
  mainPathRecords: number;
  offPathRecords: number;
  /** Records that appeared twice with the same uuid and were dropped. */
  duplicateRecords?: number;
}

/** Part of a session, when only part was told (scope.ts). */
export interface PlaybackScope {
  fromChapter: number;
  toChapter: number;
  /** Chapters kept. */
  chapters: number;
  /** Chapters in the whole session. */
  of: number;
  sessionStartedAt: string;
  sessionEndedAt: string;
}

export interface Synopsis {
  headline: string;
  firstPrompt?: string;
  phaseSequence: Phase[];
  /** Share of the session spent in each phase, by beat count. */
  phaseMix: Array<{ phase: Phase; chapters: number; beats: number; share: number }>;
  filesTouched: string[];
  totals: {
    chapters: number;
    beats: number;
    commands: number;
    lookups: number;
    edits: number;
    screenshots: number;
    questions: number;
    errors: number;
  };
  /** Every failure in the session and what followed it, in order. */
  recoveries?: Recovery[];
  /** Filled by a model-backed story engine. */
  lessons?: string[];
}

/** One command worth showing in full, with its plain-English annotation. */
export interface KeyCommand {
  command: string;
  /** The model's own description of what it was for. */
  goal?: string;
  /** What the command does, in plain English. */
  plain?: string;
  /** First lines of what came back. */
  output?: string;
  failed?: boolean;
  /** How long it really took, when that is worth saying. */
  took?: string;
  /** Replay timing, so the article can animate the same commands it prints. */
  typeMs?: number;
  waitMs?: number;
}

/** A section of the article: one milestone in the story. */
export interface ArticleSection {
  number: number;
  heading: string;
  chapterIndex: number;
  phase: Phase;
  /** What was asked, in the person's own words. */
  ask?: string;
  /** The model's own explanation, lightly selected. */
  narrative: string[];
  /** What was true at the end of this milestone. */
  finding?: string;
  change?: {
    filePath: string;
    added: number;
    removed: number;
    hunk?: PatchHunk;
    /** Lines omitted from the shown hunk. */
    hunkTruncated?: number;
    /** How many separate edits landed in this file. */
    edits?: number;
  };
  /** Every file the step changed, largest first. */
  codeFiles?: Array<{ file: string; added: number; removed: number }>;
  /** What the code does, in plain English. Filled by an engine. */
  codeExplained?: string;
  image?: BeatImage;
  moments: TeachingMoment[];
  /** Steps skipped between the previous milestone and this one. */
  bridge?: string;
  /** Everything the model said in this chapter, for a summarising engine. */
  allNarration?: string[];
  filesChanged?: string[];
  /** Filled by a model-backed engine. */
  aiSummary?: string;
  whyItMattered?: string;
  /** The tools and technique behind this step, named plainly. */
  howItWorked?: string;
  /** A short, annotated excerpt of the commands that did the work. */
  keyCommands?: KeyCommand[];
  /** A wider sample, sent to an engine so it can name the real tooling. */
  allCommands?: KeyCommand[];
  /** Questions put to the web or a connected service, with the first line of the answer. */
  lookups?: Array<{ what: string; service: string; answer?: string }>;
  /** One verbatim sentence of the model's narration that shows its thinking. */
  quote?: string;
  /** Learn mode: the main technique, a question to ask before reading, an exercise to practise it. */
  technique?: string;
  predict?: string;
  tryIt?: string;
  /** Why an engine chose this chapter as a milestone. */
  pickReason?: string;
  /** What went wrong in this step and how each failure ended, one line each. */
  failures?: string[];
}

/** A lesson tied to the moment that taught it. */
export interface Lesson {
  lesson: string;
  /** Milestone number where it was on display. */
  seenIn?: number;
  /** What would have gone wrong without it. */
  withoutIt?: string;
}

export interface Decision {
  question: string;
  chosen?: string;
  options: string[];
  /** One-line restatement, when an engine wrote one. */
  oneLine?: string;
  /** What choosing this changed downstream. */
  consequence?: string;
}

/** One file in the built project. */
export interface StructureFile {
  /** Path relative to the project root. */
  path: string;
  added: number;
  removed: number;
  /** One short line on what it is for. Filled by an engine. */
  note?: string;
}

/** The shape of what was built, for a reader who wants past the narrative. */
export interface Structure {
  files: StructureFile[];
  /** How the pieces fit together, and how the framework was used. */
  overview?: string;
  /** The choices worth knowing about, one line each. */
  decisions?: string[];
  /** The single most telling piece of source, shown in full. */
  highlight?: {
    file: string;
    /** Source lines, with diff markers stripped when it is a new file. */
    lines: string[];
    truncated?: number;
    /** Why this is the code worth reading. */
    note?: string;
  };
}

/** A readable write-up of a session: the arc, not the keystrokes. */
export interface Article {
  /** Who it was written for. Absent means the overview, as on every page before modes. */
  mode?: Mode;
  /** Set when the article tells only part of the session. */
  scope?: PlaybackScope;
  /** Learn mode: how the ask was broken into smaller problems, in order. */
  decomposition?: Array<{ subproblem: string; whyFirst: string; seenIn?: number }>;
  title: string;
  standfirst: string;
  readingMinutes: number;
  context: {
    project: string;
    kind: string;
    trigger?: string;
    /** How the session opened: a complaint, a question, or a request. */
    opening: string;
    /** The sentence that frames why the work started. */
    framing: string;
    span: string;
    stakes: string;
    /** The first thing the assistant said about the work, so an engine can say what the project is. */
    firstWords?: string;
    /** The last thing the person asked, and how the last exchange ended, verbatim. */
    lastAsk?: string;
    lastOutcome?: string;
    /** Model-written situation paragraph, when an engine ran. */
    situation?: string;
  };
  sections: ArticleSection[];
  decisions: Decision[];
  outcome: {
    filesChanged: number;
    linesChanged: number;
    shipped: string[];
    closing?: string;
    /** Files written straight from the shell (heredocs), which the counts above cannot see. */
    shellWrites?: number;
  };
  takeaways: TeachingMoment[];
  /** How many exchanges the article was distilled from. */
  totalChapters: number;
  /** Model-written lessons, when an engine ran. */
  lessons?: Lesson[];
  /** What was built: the file tree, the shape of it, and one real excerpt. */
  structure?: Structure;
  /** What it looked like at the end: the session's last screenshot. */
  closingImage?: BeatImage;
  /** Every failure in the session and how it ended, for an engine to close the loop on. */
  recoveries?: Recovery[];
  /** Plain meanings of the technical words on the page. General definitions, not facts from the session. */
  glossary?: Array<{ term: string; meaning: string }>;
  /**
   * How the work was approached: the decisions in order, each with its reason
   * and, when the material names one, the alternative that was not taken.
   * Offline, these are the assistant's own explaining sentences, selected.
   */
  approach?: Array<{ step: string; why: string; rejected?: string }>;
  /** The tools and techniques reached for, each explained once by what it is for. */
  tools?: Array<{ name: string; what: string; why: string }>;
  /** Where it got stuck, what it did, and how that ended, as a reader would tell it. */
  stuck?: Array<{ problem: string; response: string; ended: string }>;
  /** Permission checks ("commit, push and deploy?") left out of `decisions`, counted so the page can say so. */
  routineDecisions?: number;
  /** Which sessions this was built from; more than one for a series. */
  sources: Array<{ id: string; title: string; startedAt: string }>;
  engine: 'heuristic' | 'claude-code';
  session: SessionMeta;
  redactionMode: 'off' | 'standard' | 'strict';
  redactionCount: number;
  generatedAt: string;
}

export interface Playback {
  version: 1;
  session: SessionMeta;
  synopsis: Synopsis;
  chapters: Chapter[];
  redactions: RedactionEntry[];
  /** Built to leave this machine: redacted, and carrying no screenshots. */
  share?: boolean;
  /**
   * How the page should present itself. Absent for a reader build, so pages
   * built before this existed are byte-for-byte what they were.
   */
  /** Set when only part of the session was kept (scope.ts). */
  scope?: PlaybackScope;
  view?: PlaybackView;
  redactionMode: 'off' | 'standard' | 'strict';
  stats: ParseStats;
  generatedAt: string;
}
