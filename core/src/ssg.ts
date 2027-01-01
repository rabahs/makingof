/**
 * Static site generators: a post where each one expects it.
 *
 * Every generator agrees on Markdown with front matter and disagrees on the
 * rest: where posts live, where pictures go and how a page links to them,
 * what raw HTML survives, and which characters mean something. A preset is
 * those few facts. Each writes the post as a draft, so nothing goes live
 * before the author has read it.
 */

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { frontmatterBlock, stripComments } from './markdown.ts';

export type Ssg = 'astro' | 'hugo' | 'jekyll' | 'eleventy' | 'mkdocs' | 'docusaurus';
export const SSGS: Ssg[] = ['astro', 'hugo', 'jekyll', 'eleventy', 'mkdocs', 'docusaurus'];

export interface SsgPost {
  slug: string;
  title: string;
  description: string;
  /** YYYY-MM-DD */
  date: string;
  /** The post body, with media referenced as media/<file>. */
  markdown: string;
  /** Media used by the post: paths relative to `from`, all under media/. */
  media: string[];
  from: string;
}

export interface SsgResult {
  /** The Markdown file, relative to the site root. */
  post: string;
  files: string[];
  /** What the author has to do or know for this generator. */
  notes: string[];
}

/** A slug from a title: lower case, hyphens, at most 60 characters. */
export function slugOf(title: string): string {
  return title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'making-of';
}

/** Braces start an expression in MDX. A pair already escaped is left as it is, or the brace would come free again. */
function escapeBraces(line: string): string {
  return line.replace(/\\.|[{}]/g, (m) => (m.length > 1 ? m : `\\${m}`));
}

function rewriteMedia(md: string, to: (file: string) => string): string {
  return md.replace(/(\]\(|src="|poster=")media\/([^)"\s]+)/g, (_m, lead: string, file: string) => `${lead}${to(file)}`);
}

interface Layout {
  post: string;
  mediaDir: string;
  link: (file: string) => string;
  frontmatter: Record<string, unknown>;
  body: (md: string) => string;
  notes: string[];
}

function layout(ssg: Ssg, p: SsgPost): Layout {
  const base = { title: p.title, description: p.description };
  switch (ssg) {
    case 'astro':
      return {
        post: `src/content/blog/${p.slug}.md`,
        mediaDir: `public/blog/${p.slug}`,
        link: (f) => `/blog/${p.slug}/${f}`,
        // Both date names in use by Astro blogs; a collection schema keeps the one it knows.
        frontmatter: { ...base, pubDate: p.date, date: p.date, draft: true },
        body: (md) => md,
        notes: ['Set draft: false when you have read it. If your blog lives elsewhere than src/content/blog, move the file; pictures are under public/blog/<slug>/.'],
      };
    case 'hugo':
      return {
        post: `content/posts/${p.slug}/index.md`,
        mediaDir: `content/posts/${p.slug}/media`,
        link: (f) => `media/${f}`,
        frontmatter: { ...base, date: p.date, draft: true },
        body: (md) => md,
        notes: ['A page bundle: the pictures sit beside index.md. Hugo drops raw HTML (the clips, the folded list of messages) unless config has markup.goldmark.renderer.unsafe = true.', 'Set draft: false when you have read it.'],
      };
    case 'jekyll':
      return {
        post: `_posts/${p.date}-${p.slug}.md`,
        mediaDir: `assets/${p.slug}`,
        link: (f) => `/assets/${p.slug}/${f}`,
        frontmatter: { ...base, layout: 'post', date: p.date, published: false },
        // Session text can contain {{ or {%, which Liquid would try to run.
        body: (md) => `{% raw %}\n${md}\n{% endraw %}`,
        notes: ['Set published: true when you have read it. Picture links are absolute (/assets/<slug>/); prefix your baseurl if the site has one.'],
      };
    case 'eleventy':
      return {
        post: `posts/${p.slug}/index.md`,
        mediaDir: `posts/${p.slug}/media`,
        link: (f) => `media/${f}`,
        frontmatter: { ...base, date: p.date, tags: ['posts'], draft: true },
        body: (md) => md,
        notes: ['Eleventy copies only templates: add eleventyConfig.addPassthroughCopy("posts/**/media/*") so the pictures are published.', 'draft: true is honoured when your config filters drafts; remove it when you have read the post.'],
      };
    case 'mkdocs':
      return {
        post: `docs/${p.slug}.md`,
        mediaDir: `docs/${p.slug}`,
        link: (f) => `${p.slug}/${f}`,
        frontmatter: { ...base, date: p.date, draft: true },
        body: (md) => md.replace(/<details>/g, '<details markdown="1">'),
        notes: ['Enable the md_in_html extension (markdown_extensions: [md_in_html]) so the folded list of messages renders. Add the page to nav if your site lists pages by hand.'],
      };
    case 'docusaurus':
      return {
        post: `blog/${p.date}-${p.slug}/index.md`,
        mediaDir: `blog/${p.date}-${p.slug}/media`,
        link: (f) => `./media/${f}`,
        frontmatter: { ...base, slug: p.slug, date: p.date, draft: true },
        // Docusaurus reads .md as MDX: comments are not allowed and braces start expressions.
        body: (md) => stripComments(md)
          .split('\n')
          .map((l) => (/^\s*</.test(l) || /^\s*(```|~~~)/.test(l) ? l : escapeBraces(l)))
          .join('\n'),
        notes: ['Set draft: false when you have read it.'],
      };
  }
}

/**
 * Write the post into a site's own layout under `root`, refusing to replace
 * a post that is already there unless `force` is given.
 */
export function writeSsg(ssg: Ssg, root: string, p: SsgPost, force = false): SsgResult {
  const l = layout(ssg, p);
  const postPath = join(root, l.post);
  if (existsSync(postPath) && !force) throw new Error(`${l.post} already exists in ${root}. Choose another --slug, or pass --force to replace it.`);
  const body = l.body(rewriteMedia(p.markdown, (f) => l.link(f)));
  mkdirSync(dirname(postPath), { recursive: true });
  writeFileSync(postPath, `${frontmatterBlock(l.frontmatter)}\n${body.trim()}\n`);
  const files = [l.post];
  for (const m of p.media) {
    const file = m.replace(/^media\//, '');
    const to = join(root, l.mediaDir, file);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(p.from, m), to);
    files.push(join(l.mediaDir, file));
  }
  return { post: l.post, files, notes: l.notes };
}
