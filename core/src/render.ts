/**
 * Render a Playback into a standalone HTML page.
 *
 * The page is self-contained: styles, script and data are inlined so it can be
 * opened straight from disk, mailed, or archived after the 30-day session
 * cleanup removes the source transcript.
 */

import { readFileSync } from 'node:fs';
import { articleToMarkdown, markdownToHtml } from './markdown.ts';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readingMinutes } from './article.ts';
import type { Article, Playback } from './model.ts';
import type { Caption } from './terminal.ts';
import type { LibraryEntry } from './library.ts';

const here = dirname(fileURLToPath(import.meta.url));
const TEMPLATE = join(here, '..', '..', 'viewer', 'template.html');
const ARTICLE_TEMPLATE = join(here, '..', '..', 'viewer', 'article.html');
const CAST_TEMPLATE = join(here, '..', '..', 'viewer', 'cast.html');
const LIBRARY_TEMPLATE = join(here, '..', '..', 'viewer', 'library.html');
const PRIMER = join(here, '..', '..', 'viewer', 'primer.html');

/** Escape a JSON payload so it cannot break out of its script element. */
function embeddable(json: string): string {
  return json
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Refuse to render a share build that still carries a screenshot.
 *
 * The build already forces images off for a share, so reaching this is a bug
 * rather than a user mistake. It is checked anyway because this is the last
 * point before the bytes become a file someone sends to somebody else, and an
 * image is the one thing redaction provably cannot clean.
 */
function assertShareSafe(playback: Playback): void {
  if (!playback.share) return;
  for (const chapter of playback.chapters) {
    for (const beat of chapter.beats) {
      if (beat.image?.data) {
        throw new Error(
          `Refusing to render a share build carrying a screenshot (chapter ${chapter.index}). ` +
            'Images cannot be scanned for secrets.',
        );
      }
    }
  }
}

export function renderPage(playback: Playback, templatePath = TEMPLATE): string {
  assertShareSafe(playback);
  // The primer is content, kept as content: a partial spliced in for a
  // student, and nothing at all for a reader, so their page is unchanged.
  const primer = playback.view?.primer ? readFileSync(PRIMER, 'utf8') : '';
  const template = readFileSync(templatePath, 'utf8').replace('__PRIMER__', () => primer);
  // Samples of redacted values stay in the sidecar report for local review;
  // the page only needs to know how much was removed.
  const forPage: Playback = {
    ...playback,
    redactions: playback.redactions.map(({ sample: _sample, ...r }) => r),
  };
  const json = embeddable(JSON.stringify(forPage));
  // Replacer functions throughout: a title containing `$&` is otherwise interpreted.
  return template
    .replace('__TITLE__', () => escapeHtml(playback.session.title))
    .replace('__PLAYBACK_JSON__', () => json);
}

/** Render the short, readable version of a session. */
export function renderArticle(article: Article, templatePath = ARTICLE_TEMPLATE): string {
  const template = readFileSync(templatePath, 'utf8');
  // The engine may have replaced every body paragraph since the article was
  // assembled, so the reading time is only trustworthy from here.
  const withTime: Article = { ...article, readingMinutes: readingMinutes(article) };
  const json = embeddable(JSON.stringify(withTime));
  // The same words as the built page, in the file, so a search engine, a link
  // preview or a reader without script has them. Screenshots stay in the data.
  const plain: Article = { ...withTime, closingImage: undefined, sections: withTime.sections.map((s) => ({ ...s, image: undefined })) };
  const text = markdownToHtml(articleToMarkdown(plain).body);
  const meta = [
    `<meta name="description" content="${escapeHtml(withTime.standfirst)}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:title" content="${escapeHtml(withTime.title)}">`,
    `<meta property="og:description" content="${escapeHtml(withTime.standfirst)}">`,
    `<meta name="generator" content="makingof">`,
  ].join('\n');
  return template
    .replace('__TITLE__', () => escapeHtml(withTime.title))
    .replace('__META__', () => meta)
    .replace('__ARTICLE_TEXT__', () => text)
    .replace('__ARTICLE_JSON__', () => json);
}

export interface CastPage {
  project: string;
  totalCommands: number;
  casts: Array<{
    index: number;
    title: string;
    commands: number;
    duration: number;
    events: Array<[number, string]>;
    captions: Caption[];
  }>;
}

/** A standalone page that replays the asciicast files this session produced. */
export function renderCastPage(page: CastPage, templatePath = CAST_TEMPLATE): string {
  const template = readFileSync(templatePath, 'utf8');
  const json = embeddable(JSON.stringify(page));
  return template
    .replace('__TITLE__', () => escapeHtml(`${page.project} — terminal replay`))
    .replace('__CAST_JSON__', () => json);
}

export interface LibraryPage {
  sessions: LibraryEntry[];
  home: string;
  projectsRoot: string;
  generatedAt: string;
}

/** The library: every session, grouped, searchable, served locally. */
export function renderLibrary(page: LibraryPage, templatePath = LIBRARY_TEMPLATE): string {
  const template = readFileSync(templatePath, 'utf8');
  const json = embeddable(JSON.stringify(page));
  return template.replace('__TITLE__', 'makingof').replace('__LIBRARY_JSON__', () => json);
}
