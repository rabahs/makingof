import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPlayback } from '../core/src/build.ts';
import { buildArticle } from '../core/src/article.ts';
import { articleToMarkdown, frontmatterBlock, markdownToHtml, mdText, staticPage, stripComments, tableCell } from '../core/src/markdown.ts';
import { scopeLine, scopePlayback } from '../core/src/scope.ts';
import type { Article, Playback } from '../core/src/model.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
let playback: Playback;
let article: Article;

beforeAll(async () => {
  ({ playback } = await buildPlayback({ file: join(fixtures, 'edit-chapter.jsonl'), redactMode: 'standard', images: 'keep', engine: 'heuristic' }));
  article = buildArticle(playback);
});

describe('markdown from an article', () => {
  it('follows the page: the ask, each moment, what came out, and the credit', () => {
    const { body } = articleToMarkdown(article);
    const h2 = [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    expect(h2[0]).toBe('The ask');
    for (const s of article.sections) expect(h2).toContain(mdText(s.heading));
    expect(h2).toContain('What came out of it');
    expect(body).toContain('[makingof](https://github.com/rabahs/makingof)');
  });

  it('folds the record as the page does, and unfolds it on request', () => {
    const withChange = { ...article, sections: article.sections.map((s) => ({ ...s, keyCommands: [{ command: 'npm test', output: 'ok\n… 3 more lines', goal: 'Run the tests' }] })) };
    const folded = articleToMarkdown(withChange).body;
    expect(folded).toContain('<summary>Show the details of this step</summary>');
    // A cap that hides lines says so, in Markdown as on the page.
    expect(folded).toContain('… 3 more lines');
    const open = articleToMarkdown(withChange, { unfold: true }).body;
    expect(open).not.toContain('<details>');
    expect(open).toContain('$ npm test');
  });

  it('writes images as files beside the Markdown', () => {
    const png = Buffer.from('fakepng').toString('base64');
    const a = { ...article, closingImage: { mediaType: 'image/png', data: png } };
    const doc = articleToMarkdown(a, { mediaDir: 'media' });
    expect(doc.assets).toEqual([{ path: 'media/01.png', bytes: Buffer.from('fakepng') }]);
    expect(doc.body).toContain('![The project at the end of this session](media/01.png "Where it stood when the session ended.")');
  });

  it('keeps session text from turning into formatting', () => {
    expect(mdText('a *b* <script> # c')).toBe('a \\*b\\* \\<script\\> # c');
    expect(mdText('# heading-like')).toBe('\\# heading-like');
    expect(mdText('1. listy')).toBe('1\\. listy');
    const html = markdownToHtml(`${mdText('<img src=x onerror=alert(1)> and **not bold**')}`);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('**not bold**');
  });

  it('strips comments, and what is left cannot join up into another', () => {
    expect(stripComments('a <!-- t1 --> b')).toBe('a  b');
    expect(stripComments('a<!-- x -->b', ' ')).toBe('a b');
    expect(stripComments('a <!-<!-- x -->- y --> b')).toBe('a  b');
    expect(stripComments('never closed <!-- stays')).toBe('never closed <!-- stays');
  });

  it('keeps a table cell in its cell', () => {
    expect(tableCell('a | b')).toBe('a \\| b');
    expect(tableCell('a \\| b\n c')).toBe('a \\\\\\| b c');
  });

  it('writes front matter a YAML parser reads back', () => {
    const fm = frontmatterBlock({ title: 'He said: "no" — #1', tags: ['a', 'b'], n: 3, skip: '' });
    expect(fm).toBe('---\ntitle: "He said: \\"no\\" — #1"\ntags: ["a","b"]\nn: 3\n---\n');
  });
});

describe('markdown to html', () => {
  it('renders the subset makingof writes', () => {
    const html = markdownToHtml([
      '# Title', '', 'A *b* **c** `d` [e](https://x.test).', '', '> quoted', '> more', '',
      '- one', '- two', '', '1. first', '2. second', '',
      '```diff', '+ added <b>', '```', '',
      '![A clip](media/a.mp4 "Caption here")', '',
      '<details>', '<summary>More</summary>', '', 'inside', '', '</details>', '',
      '| a | b |', '|---|---|', '| 1 | 2 |',
    ].join('\n'));
    expect(html).toContain('<h1>Title</h1>');
    expect(html).toContain('<em>b</em> <strong>c</strong> <code>d</code> <a href="https://x.test" rel="noopener">e</a>');
    expect(html).toContain('<blockquote><p>quoted more</p></blockquote>');
    expect(html).toContain('<ul><li>one</li><li>two</li></ul>');
    expect(html).toContain('<ol><li>first</li><li>second</li></ol>');
    expect(html).toContain('<pre class="lang-diff"><code>+ added &lt;b&gt;</code></pre>');
    expect(html).toContain('<figure><video src="media/a.mp4" controls muted playsinline preload="metadata" aria-label="A clip"></video><figcaption>Caption here</figcaption></figure>');
    expect(html).toContain('<details>\n<summary>More</summary>');
    expect(html).toContain('<p>inside</p>');
    expect(html).toContain('<td>1</td><td>2</td>');
  });

  it('refuses script links', () => {
    expect(markdownToHtml('[x](javascript:alert(1))')).toContain('href="#"');
  });

  it('makes a page whose words are in the file, with share tags', () => {
    const page = staticPage({ title: 'T & co', description: 'D', bodyHtml: '<p>words</p>', url: 'https://ex.test/post/', image: 'card.png' });
    expect(page).toContain('<title>T &amp; co</title>');
    expect(page).toContain('<meta property="og:image" content="https://ex.test/post/card.png">');
    expect(page).toContain('<p>words</p>');
    expect(page).not.toContain('<script');
  });
});

describe('scope', () => {
  it('keeps the chapters asked for, with their own numbers, and says what was left out', () => {
    const many = { ...playback, chapters: [1, 2, 3, 4].map((n) => ({ ...playback.chapters[0], index: n, startedAt: `2026-11-0${n}T10:00:00Z`, endedAt: `2026-11-0${n}T11:00:00Z` })) };
    const s = scopePlayback(many, { from: '2', to: '3' });
    expect(s.chapters.map((c) => c.index)).toEqual([2, 3]);
    expect(s.scope).toMatchObject({ fromChapter: 2, toChapter: 3, chapters: 2, of: 4 });
    expect(s.session.startedAt).toBe('2026-11-02T10:00:00Z');
    expect(s.scope!.sessionStartedAt).toBe(many.session.startedAt);
    expect(scopeLine(s.scope!)).toBe('chapters 2–3 of 4');
    expect(scopePlayback(many, { from: '2026-11-03T00:00:00Z' }).chapters.map((c) => c.index)).toEqual([3, 4]);
    expect(() => scopePlayback(many, { from: '9' })).toThrow(/Nothing in this session falls between 9 and the end/);
    expect(() => scopePlayback(many, { from: 'last tuesday' })).toThrow(/chapter number or a date/);
  });

  it('puts the scope on the article and in the Markdown byline', () => {
    const s = scopePlayback(playback, { from: String(playback.chapters[0].index) });
    const a = { ...buildArticle(s), scope: s.scope };
    expect(articleToMarkdown(a).body).toContain(`chapter${s.scope!.chapters === 1 ? '' : 's'} ${s.scope!.fromChapter}`);
  });
});
