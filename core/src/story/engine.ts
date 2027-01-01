/**
 * Story engine interface.
 *
 * Two implementations swap behind this interface:
 *  - `heuristic`     offline rules, no cost, always available
 *  - `claude-code`   spawns `claude -p`, uses the user's existing login
 *
 * There is deliberately no API-key engine. Everyone who has sessions to read
 * already has the CLI installed and logged in, so a key would only make them
 * pay a second time for work they can already do.
 *
 * Every engine receives redacted text only, and the caller falls back to the
 * heuristic result on error so a build never fails because a model was down.
 */

import type { Article, Audience, Chapter, Mode } from '../model.ts';

export type EngineName = 'heuristic' | 'claude-code';

export interface StoryEngine {
  readonly name: EngineName;
  /** Rewrite the article's headings and summaries for a general reader. */
  enrichArticle(article: Article): Promise<Article>;
  /** Choose which chapters become milestones. Undefined keeps the heuristic pick. */
  chooseMilestones?(
    chapters: Chapter[],
    oneLiners: string[],
    target: number,
    projectKind: string,
  ): Promise<{ picks: number[]; reasons: Record<number, string> } | undefined>;
  /** Plain-language briefings for the playback view, keyed by chapter index. */
  enrichBriefings?(
    chapters: Chapter[],
    digests: string[],
  ): Promise<Map<number, { did: string; why: string }>>;
}

export class HeuristicEngine implements StoryEngine {
  readonly name = 'heuristic' as const;
  async enrichArticle(article: Article): Promise<Article> {
    return article;
  }
}

export interface EngineOptions {
  model?: string;
  cacheDir?: string;
  log?: (line: string) => void;
  /** Who the prose is for (modes.ts). */
  mode?: Mode;
  /** The older name for the same thing; `mode` wins when both are given. */
  voice?: Audience;
}

export async function selectEngine(name: EngineName, opts: EngineOptions = {}): Promise<StoryEngine> {
  if (name === 'heuristic') return new HeuristicEngine();
  if (name === 'claude-code') {
    const { ClaudeCodeEngine, claudeCliVersion } = await import('./claude-code.ts');
    // Fail here, with a sentence a person can act on, rather than twelve
    // times later with a stack trace each. The offline page needs no model.
    if (!(await claudeCliVersion())) {
      throw new Error(
        "Claude Code's command-line tool (`claude`) was not found on this machine. " +
          'Install it and log in (https://claude.com/claude-code) to have the prose written; the offline page works without it.',
      );
    }
    return new ClaudeCodeEngine(opts);
  }
  throw new Error(`Unknown engine "${name}". Use --engine heuristic or --engine claude-code.`);
}
