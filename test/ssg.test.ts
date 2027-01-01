import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { slugOf, SSGS, writeSsg, type Ssg } from '../core/src/ssg.ts';

function source() {
  const from = mkdtempSync(join(tmpdir(), 'makingof-ssg-src-'));
  mkdirSync(join(from, 'media'));
  writeFileSync(join(from, 'media', 'm1-door.jpg'), 'jpg');
  return {
    slug: 'building-night-harbour', title: 'Building Night Harbour', description: 'A harbour from the plans.', date: '2026-11-25', from,
    media: ['media/m1-door.jpg'],
    markdown: '# Building Night Harbour\n\nIt said {{ hello }} and {% raw %}.\n\n![The door](media/m1-door.jpg)\n\n<!-- t2 -->\n\n<details>\n<summary>More</summary>\n\nx\n\n</details>\n',
  };
}

const expected: Record<Ssg, { post: string; media: string; link: string }> = {
  astro: { post: 'src/content/blog/building-night-harbour.md', media: 'public/blog/building-night-harbour/m1-door.jpg', link: '](/blog/building-night-harbour/m1-door.jpg)' },
  hugo: { post: 'content/posts/building-night-harbour/index.md', media: 'content/posts/building-night-harbour/media/m1-door.jpg', link: '](media/m1-door.jpg)' },
  jekyll: { post: '_posts/2026-11-25-building-night-harbour.md', media: 'assets/building-night-harbour/m1-door.jpg', link: '](/assets/building-night-harbour/m1-door.jpg)' },
  eleventy: { post: 'posts/building-night-harbour/index.md', media: 'posts/building-night-harbour/media/m1-door.jpg', link: '](media/m1-door.jpg)' },
  mkdocs: { post: 'docs/building-night-harbour.md', media: 'docs/building-night-harbour/m1-door.jpg', link: '](building-night-harbour/m1-door.jpg)' },
  docusaurus: { post: 'blog/2026-11-25-building-night-harbour/index.md', media: 'blog/2026-11-25-building-night-harbour/media/m1-door.jpg', link: '](./media/m1-door.jpg)' },
};

describe('site generators', () => {
  for (const ssg of SSGS) {
    it(`writes a draft where ${ssg} expects it, with its pictures`, () => {
      const root = mkdtempSync(join(tmpdir(), `makingof-${ssg}-`));
      const r = writeSsg(ssg, root, source());
      expect(r.post).toBe(expected[ssg].post);
      expect(existsSync(join(root, expected[ssg].media))).toBe(true);
      const text = readFileSync(join(root, r.post), 'utf8');
      expect(text.startsWith('---\ntitle: "Building Night Harbour"\n')).toBe(true);
      expect(text).toMatch(/\n(draft: true|published: false)\n/);
      expect(text).toContain(expected[ssg].link);
      expect(() => writeSsg(ssg, root, source())).toThrow(/already exists/);
    });
  }

  it('keeps Liquid from running session text in Jekyll, and MDX from reading it in Docusaurus', () => {
    const j = mkdtempSync(join(tmpdir(), 'makingof-j-'));
    const jt = readFileSync(join(j, writeSsg('jekyll', j, source()).post), 'utf8');
    expect(jt).toContain('{% raw %}\n# Building Night Harbour');
    const d = mkdtempSync(join(tmpdir(), 'makingof-d-'));
    const dt = readFileSync(join(d, writeSsg('docusaurus', d, source()).post), 'utf8');
    expect(dt).toContain('It said \\{\\{ hello \\}\\}');
    expect(dt).not.toContain('<!--');
  });

  it('makes slugs from titles', () => {
    expect(slugOf('Building Night Harbour — from the old plans!')).toBe('building-night-harbour-from-the-old-plans');
    expect(slugOf('Šárka Café')).toBe('sarka-cafe');
  });
});
