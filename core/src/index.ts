/**
 * The public surface of the library.
 *
 * The CLI is one caller of this, not the other way round. Everything here is
 * pure and writes no files: rendering returns a string and the caller decides
 * where it goes. The one exception is the story engine's response cache.
 */

export type * from './model.ts';

export {
  listSessions,
  projectsRoot,
  resolveSession,
  sessionsForProject,
  type SessionRef,
} from './discover.ts';

export { parseSession, type ParsedSession } from './parse.ts';

export {
  buildPlayback,
  buildPlaybackFrom,
  learnFromFile,
  type BuildOptions,
  type BuildResult,
} from './build.ts';

export { buildSeries, type SeriesResult } from './series.ts';

export {
  resolvePolicy,
  type ImageMode,
  type OutputPolicy,
} from './policy.ts';

export {
  buildArticle,
  chapterOneLiner,
  milestoneTarget,
  pickMilestones,
  readingMinutes,
  type ArticleOptions,
} from './article.ts';

export { renderArticle, renderCastPage, renderPage } from './render.ts';

export {
  castCaptions,
  castEvents,
  castLines,
  toAsciicast,
  toWebVTT,
} from './terminal.ts';

export { loadTerms, Redactor, type RedactMode } from './redact.ts';

export {
  selectEngine,
  type EngineName,
  type EngineOptions,
  type StoryEngine,
} from './story/engine.ts';

export { buildChapters, buildStory, buildSynopsis } from './story/heuristic.ts';

export { annotateMoves, moveText, RULES, thinMoves } from './moves.ts';

export {
  Library,
  libraryHome,
  proseEstimate,
  type LibraryEntry,
  type LibraryOptions,
  type SessionState,
  type WriteProgress,
} from './library.ts';

export { serve, type RunningServer, type ServeOptions } from './serve.ts';
export { renderLibrary, type LibraryPage } from './render.ts';
