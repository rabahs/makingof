/**
 * The library: every session on the machine, built on demand, kept.
 *
 * This is the state behind the served pages, with no HTTP in it. It knows
 * where sessions live, builds a page the first time one is opened and keeps it
 * in memory keyed by the transcript's size and mtime, follows a session that is
 * still being written, copies what has been opened into an archive so it
 * outlives Claude Code's thirty-day cleanup, and runs the model engine on
 * request. Everything a test wants to exercise is here; the server is a thin
 * layer of routes over it.
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { composeArticle, milestoneTarget } from './article.ts';
import { buildPlayback } from './build.ts';
import { listSessions, projectsRoot, type SessionRef } from './discover.ts';
import type { Audience, Mode, Playback } from './model.ts';
import { modeForAudience } from './modes.ts';
import { renderArticle, renderPage } from './render.ts';
import { selectEngine, type EngineName, type EngineOptions, type StoryEngine } from './story/engine.ts';

/** A transcript written to more recently than this is happening right now. */
export const LIVE_MINUTES = 3;
/** A live session is rebuilt at most this often, however fast it grows. */
export const REBUILD_EVERY_MS = 5_000;
/** Stop following a live session once nobody has asked about it for this long. */
export const FOLLOW_IDLE_MS = 60_000;
/** Built pages kept in memory. Each can be several megabytes. */
export const PAGE_CACHE_MAX = 8;
/** Bump when the article's structure changes, so pages written in the old shape rewrite themselves. */
export const ARTICLE_SHAPE = 2;

import { libraryHome } from './home.ts';
import { keepSession } from './keep.ts';
export { libraryHome };

export interface LibraryOptions {
  home?: string;
  projectsRoot?: string;
  termsFile?: string;
  /** Who the pages are for (modes.ts); the library has always written for a learner. */
  mode?: Mode;
  /** The older name for the same thing; `mode` wins when both are given. */
  audience?: Audience;
  log?: (line: string) => void;
  /** How often a live session is rebuilt; tests shorten it. */
  rebuildEveryMs?: number;
  /** How the model engine is obtained; tests substitute one that spends nothing. */
  engine?: (opts: EngineOptions) => Promise<StoryEngine>;
}

/** What the library page shows about a session, all of it cheap to know. */
export interface LibraryEntry extends Omit<SessionRef, 'modified'> {
  modified: string;
  /** Being written right now. */
  live: boolean;
  /** The source is gone; this is served from the archive copy. */
  archived: boolean;
  /** An article written by the model exists for it. */
  enriched: boolean;
  /** Known only once a page has been built. */
  chapters?: number;
  writing?: WriteProgress;
}

export interface BuildKey {
  mtimeMs: number;
  bytes: number;
}

export interface BuiltPage {
  key: string;
  built: BuildKey;
  builtAt: number;
  playback: Playback;
  html: string;
}

export interface SessionState {
  id: string;
  live: boolean;
  archived: boolean;
  source: BuildKey | null;
  built: (BuildKey & { key: string; chapters: number; beats: number }) | null;
  enriched: boolean;
  writing: WriteProgress | null;
}

export interface WriteProgress {
  phase: 'choosing' | 'writing' | 'done' | 'failed';
  calls: number;
  estimate: number;
  startedAt: string;
  message?: string;
}

export function buildKeyOf(file: string): BuildKey {
  const st = statSync(file);
  return { mtimeMs: st.mtimeMs, bytes: st.size };
}

/** Keyed on the file's name, not its path: the key reaches the served page, and the path says who the reader is. */
export function keyString(file: string, k: BuildKey): string {
  return `${basename(file)}|${Math.round(k.mtimeMs)}|${k.bytes}`;
}

/** What running the model engine would cost, stated before it is spent. */
export function proseEstimate(chapterCount: number): { calls: number; minutes: number } {
  // One call to pick, one per milestone, and three for the whole piece.
  const calls = milestoneTarget(chapterCount) + 4;
  // Calls run three at a time and take about ten seconds each.
  return { calls, minutes: Math.max(1, Math.ceil((calls / 3) * 10 / 60)) };
}

const SESSIONS_MEMO_MS = 5_000;

export class Library {
  readonly home: string;
  readonly projectsRoot: string;
  private readonly termsFile?: string;
  private readonly mode: Mode;
  private readonly log: (line: string) => void;
  private readonly rebuildEveryMs: number;
  private readonly engineFor: (opts: EngineOptions) => Promise<StoryEngine>;

  private pages = new Map<string, BuiltPage>();
  private articles = new Map<string, { key: string; html: string }>();
  private building = new Map<string, Promise<BuiltPage>>();
  private sessionsMemo?: { at: number; list: LibraryEntry[] };
  private followers = new Map<string, { timer: NodeJS.Timeout; lastPolled: number }>();
  private writes = new Map<string, WriteProgress>();
  private writing = false;

  constructor(opts: LibraryOptions = {}) {
    this.home = opts.home ?? libraryHome();
    this.projectsRoot = opts.projectsRoot ?? projectsRoot();
    this.mode = opts.mode ?? (opts.audience ? modeForAudience(opts.audience) : 'learn');
    this.log = opts.log ?? (() => {});
    this.rebuildEveryMs = opts.rebuildEveryMs ?? REBUILD_EVERY_MS;
    this.engineFor = opts.engine ?? ((o) => selectEngine('claude-code', o));
    const own = join(this.home, 'redact.json');
    this.termsFile = opts.termsFile ?? (existsSync(own) ? own : resolve('redact.json'));
    // Transcripts, pages with screenshots, and model answers: readable by
    // this user only, like ~/.claude itself.
    for (const d of ['library', 'archive', 'cache']) mkdirSync(join(this.home, d), { recursive: true, mode: 0o700 });
  }

  private get archiveRoot(): string {
    return join(this.home, 'archive');
  }

  // ---- listing --------------------------------------------------------------

  /**
   * Every session, live root and archive merged by id. A live entry wins; one
   * that exists only in the archive is marked so. Peeks only, never parses,
   * and remembers the answer for a few seconds so a page and its poll do not
   * both pay for it.
   */
  async sessions(): Promise<LibraryEntry[]> {
    const now = Date.now();
    if (this.sessionsMemo && now - this.sessionsMemo.at < SESSIONS_MEMO_MS) return this.sessionsMemo.list;

    const live = existsSync(this.projectsRoot) ? await listSessions(this.projectsRoot) : [];
    const kept = await listSessions(this.archiveRoot);
    const byId = new Map<string, LibraryEntry>();
    for (const s of live) byId.set(s.id, this.entry(s, now, false));
    for (const s of kept) if (!byId.has(s.id)) byId.set(s.id, this.entry(s, now, true));

    const list = [...byId.values()].sort((a, b) => Date.parse(b.modified) - Date.parse(a.modified));
    this.sessionsMemo = { at: now, list };
    return list;
  }

  private entry(s: SessionRef, now: number, archived: boolean): LibraryEntry {
    const { modified, ...rest } = s;
    const page = this.pages.get(s.id);
    return {
      ...rest,
      modified: modified.toISOString(),
      live: !archived && now - modified.getTime() < LIVE_MINUTES * 60_000,
      archived,
      enriched: this.articleCurrent(s.id),
      chapters: page?.playback.chapters.length,
      writing: this.writes.get(s.id),
    };
  }

  async locate(id: string): Promise<{ file: string; entry: LibraryEntry } | undefined> {
    const entry = (await this.sessions()).find((s) => s.id === id);
    return entry ? { file: entry.file, entry } : undefined;
  }

  // ---- building -------------------------------------------------------------

  /**
   * The playback page for a session, from memory when the transcript has not
   * changed. Opening a live-root session archives it. A rebuild for a growing
   * file happens at most every REBUILD_EVERY_MS; between rebuilds the page
   * that exists is served, and the follow timer catches up.
   */
  async playback(id: string, why: 'open' | 'follow' = 'open'): Promise<BuiltPage | undefined> {
    const found = await this.locate(id);
    if (!found) return undefined;
    const { file, entry } = found;
    const key = keyString(file, buildKeyOf(file));

    const have = this.pages.get(id);
    if (have && have.key === key) return have;
    if (have && why === 'open' && Date.now() - have.builtAt < this.rebuildEveryMs) return have;

    const inFlight = this.building.get(id);
    if (inFlight) return inFlight;

    const work = this.build(id, file, key).finally(() => this.building.delete(id));
    this.building.set(id, work);
    const page = await work;
    if (why === 'open' && !entry.archived) this.archive(entry);
    return page;
  }

  private async build(id: string, file: string, key: string): Promise<BuiltPage> {
    const built = buildKeyOf(file);
    const started = Date.now();
    const { playback } = await buildPlayback({
      file,
      redactMode: 'standard',
      images: 'keep',
      engine: 'heuristic',
      mode: this.mode,
      termsFile: this.termsFile,
    });
    const html = renderPage(playback);
    const page: BuiltPage = { key, built, builtAt: Date.now(), playback, html };
    this.remember(id, page);
    this.log(`built ${id.slice(0, 8)} in ${Date.now() - started} ms`);
    this.articles.delete(id);
    try {
      writeFileSync(join(this.home, 'library', `${id}.html`), html, { mode: 0o600 });
    } catch (err) {
      // Served from memory regardless, but the README promises a copy on disk.
      this.log(`could not keep a copy of ${id.slice(0, 8)}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return page;
  }

  private remember(id: string, page: BuiltPage): void {
    this.pages.delete(id);
    this.pages.set(id, page);
    while (this.pages.size > PAGE_CACHE_MAX) {
      const oldest = this.pages.keys().next().value as string;
      this.pages.delete(oldest);
    }
  }

  private articlePath(id: string): string {
    return join(this.home, 'library', `${id}.article.html`);
  }

  /**
   * A written article is only current if it was written in the article's
   * present shape. The shape number is bumped when the page's structure
   * changes; a page written before that is still served, but counts as not
   * written, so opening it rewrites it (cheaply, from cached answers) and the
   * reader ends up on the current shape without pressing anything.
   */
  private articleCurrent(id: string): boolean {
    const path = this.articlePath(id);
    if (!existsSync(path)) return false;
    try {
      const meta = JSON.parse(readFileSync(`${path}.json`, 'utf8')) as { shape?: number };
      return meta.shape === ARTICLE_SHAPE;
    } catch {
      return false;
    }
  }

  /** The article: the model-written one if it exists, else a heuristic one from the playback. */
  async article(id: string): Promise<{ html: string; engine: EngineName } | undefined> {
    const enriched = this.articlePath(id);
    if (existsSync(enriched)) return { html: readFileSync(enriched, 'utf8'), engine: 'claude-code' };
    const page = await this.playback(id, 'open');
    if (!page) return undefined;
    const have = this.articles.get(id);
    if (have && have.key === page.key) return { html: have.html, engine: 'heuristic' };
    const engine = await selectEngine('heuristic');
    const { article } = await composeArticle(page.playback, engine);
    const html = renderArticle(article);
    this.articles.set(id, { key: page.key, html });
    return { html, engine: 'heuristic' };
  }

  // ---- following a live session --------------------------------------------

  async state(id: string): Promise<SessionState | undefined> {
    const found = await this.locate(id);
    if (!found) return undefined;
    const follower = this.followers.get(id);
    if (follower) follower.lastPolled = Date.now();
    let source: BuildKey | null = null;
    try {
      source = buildKeyOf(found.file);
    } catch {
      source = null;
    }
    const page = this.pages.get(id);
    return {
      id,
      live: found.entry.live,
      archived: found.entry.archived,
      source,
      built: page
        ? { ...page.built, key: page.key, chapters: page.playback.chapters.length, beats: page.playback.synopsis.totals.beats }
        : null,
      enriched: this.articleCurrent(id),
      writing: this.writes.get(id) ?? null,
    };
  }

  /** Rebuild a live session as it grows, at most every REBUILD_EVERY_MS, until nobody is looking. */
  follow(id: string): void {
    if (this.followers.has(id)) return;
    const timer = setInterval(() => void this.tick(id), this.rebuildEveryMs);
    timer.unref();
    this.followers.set(id, { timer, lastPolled: Date.now() });
  }

  private async tick(id: string): Promise<void> {
    const f = this.followers.get(id);
    if (!f) return;
    if (Date.now() - f.lastPolled > FOLLOW_IDLE_MS) {
      clearInterval(f.timer);
      this.followers.delete(id);
      return;
    }
    const found = await this.locate(id);
    if (!found || !found.entry.live) return;
    const key = keyString(found.file, buildKeyOf(found.file));
    if (this.pages.get(id)?.key === key || this.building.has(id)) return;
    await this.playback(id, 'follow').catch((err) => this.log(`follow ${id.slice(0, 8)}: ${String(err)}`));
  }

  // ---- keeping what was opened ----------------------------------------------

  /**
   * Copy a transcript into the archive so it outlives the thirty-day cleanup.
   * Once per user click, never from the follow timer; identical size and mtime
   * means it is already there. Written to a temp name and renamed, so a half
   * copy is never mistaken for a whole one.
   */
  archive(entry: LibraryEntry): boolean {
    let changed: boolean;
    try {
      changed = keepSession(entry.file, entry.projectSlug, entry.id, this.archiveRoot);
    } catch {
      return false;
    }
    if (changed) this.sessionsMemo = undefined;
    return changed;
  }


  // ---- the model engine, on request -----------------------------------------

  /**
   * Write the article with the model. One at a time across the whole library:
   * it spends the user's own Claude quota, so two clicks must not mean two
   * runs. Progress is kept for a while after it finishes so a page that asks
   * late still sees the answer.
   */
  async write(id: string, opts: { model?: string } = {}): Promise<{ progress: WriteProgress; started: boolean }> {
    const current = this.writes.get(id);
    if (current && (current.phase === 'choosing' || current.phase === 'writing')) {
      return { progress: current, started: false };
    }
    if (this.writing) throw new AlreadyWritingError();
    // Reserve before the first await: a page open and a button press arriving
    // together would otherwise both start a run and pay twice.
    const progress: WriteProgress = { phase: 'choosing', calls: 0, estimate: 0, startedAt: new Date().toISOString() };
    this.writes.set(id, progress);
    this.writing = true;
    let page: BuiltPage | undefined;
    try {
      page = await this.playback(id, 'open');
    } finally {
      if (!page) {
        this.writing = false;
        this.writes.delete(id);
      }
    }
    if (!page) throw new Error(`No session ${id}`);
    progress.estimate = proseEstimate(page.playback.chapters.length).calls;

    void (async () => {
      try {
        const engine = await this.engineFor({
          model: opts.model,
          mode: this.mode,
          cacheDir: join(this.home, 'cache'),
          log: (line) => {
            this.log(line);
            const m = line.match(/^\s*(\d+)\/(\d+)/);
            if (m) progress.calls = Number(m[1]);
          },
        });
        const { article } = await composeArticle(page.playback, engine, {
          mode: this.mode,
          log: this.log,
          onPhase: (phase) => {
            progress.phase = phase;
          },
        });
        if (article.engine !== 'claude-code') {
          throw new Error('The model answered none of the calls, so there is nothing written to show; the offline page stays.');
        }
        writeFileSync(this.articlePath(id), renderArticle(article), { mode: 0o600 });
        writeFileSync(`${this.articlePath(id)}.json`, JSON.stringify({ shape: ARTICLE_SHAPE, writtenAt: new Date().toISOString() }), { mode: 0o600 });
        progress.phase = 'done';
      } catch (err) {
        progress.phase = 'failed';
        progress.message = err instanceof Error ? err.message : String(err);
      } finally {
        this.writing = false;
        this.sessionsMemo = undefined;
        setTimeout(() => {
          if (this.writes.get(id) === progress) this.writes.delete(id);
        }, 10 * 60_000).unref();
      }
    })();

    return { progress, started: true };
  }

  close(): void {
    for (const f of this.followers.values()) clearInterval(f.timer);
    this.followers.clear();
  }
}

export class AlreadyWritingError extends Error {
  constructor() {
    super('Another article is being written; one at a time.');
    this.name = 'AlreadyWritingError';
  }
}
