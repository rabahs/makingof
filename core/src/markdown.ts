/**
 * Markdown: the form every write-up can take.
 *
 * The interactive viewer builds its text in the browser, which is right for a
 * page read on this machine and wrong for anything that has to live on a
 * blog: a static site generator, a search engine and a link preview all need
 * the words in the file. So every article can also be written as Markdown,
 * and Markdown can be turned into a page with no script at all.
 *
 * Three pure functions, nothing written to disk:
 *   articleToMarkdown  an Article in the order and wording of the viewer, with
 *                      the record folded into <details> as it is on the page
 *   markdownToHtml     the subset makingof writes, rendered without a library
 *   staticPage         a complete page around that HTML, readable with no JS
 */

import type { Article, ArticleSection, BeatImage, KeyCommand } from './model.ts';
import { scopeLine } from './scope.ts';

export interface MdAsset {
  /** Path relative to the Markdown file. */
  path: string;
  bytes: Buffer;
}

export interface MarkdownDoc {
  title: string;
  /** One or two plain sentences: the page's meta description. */
  description: string;
  /** Values a site generator files the page by; presets rename the keys. */
  frontmatter: Record<string, string | number | boolean | string[]>;
  body: string;
  assets: MdAsset[];
}

export interface ArticleMarkdownOptions {
  /** Folder for images, relative to the Markdown file. Default "media". */
  mediaDir?: string;
  /** Show the record (commands, changes) open rather than folded. */
  unfold?: boolean;
}

// ---------------------------------------------------------------- escaping

/** Text from a session, safe to put in a Markdown paragraph. */
export function mdText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/([`*_[\]<>|])/g, '\\$1')
    .replace(/^(\s*)([#+-])(\s)/gm, '$1\\$2$3')
    .replace(/^(\s*)(\d+)\.(\s)/gm, '$1$2\\.$3')
    .replace(/\r?\n+/g, ' ')
    .trim();
}

/**
 * Markdown without its HTML comments. Repeated until nothing changes, so what
 * is left around one comment cannot join up into another.
 */
export function stripComments(md: string, fill = ''): string {
  let text = md;
  for (;;) {
    let out = '';
    let at = 0;
    for (;;) {
      const open = text.indexOf('<!--', at);
      const close = open < 0 ? -1 : text.indexOf('-->', open + 4);
      if (close < 0) break;
      out += text.slice(at, open) + fill;
      at = close + 3;
    }
    if (at === 0) return text;
    text = out + text.slice(at);
  }
}

/** Text safe inside one cell of a Markdown table: backslashes first, so none can undo the escaped pipe. */
export function tableCell(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
}

function fence(body: string, lang = ''): string {
  // A fence longer than any run of backticks inside, so session text cannot close it.
  const longest = Math.max(2, ...(body.match(/`+/g) ?? []).map((r) => r.length));
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${body.replace(/\s+$/, '')}\n${f}`;
}

const MODEL_RE = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/;

/** "claude-opus-5-5" → "Claude Opus 5.5", as the viewer shows it. */
export function modelName(id: string): string {
  const m = MODEL_RE.exec(id);
  if (!m) return id;
  return `Claude ${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

function plural(n: number, one: string): string {
  return `${n} ${n === 1 ? one : `${one}s`}`;
}

function ext(mediaType: string): string {
  return mediaType.includes('png') ? 'png' : mediaType.includes('webp') ? 'webp' : mediaType.includes('gif') ? 'gif' : 'jpg';
}

// ---------------------------------------------------------------- article → markdown

export function articleToMarkdown(a: Article, opts: ArticleMarkdownOptions = {}): MarkdownDoc {
  // An engineer reads the record itself: deep mode shows it open.
  if (a.mode === 'deep' && opts.unfold === undefined) opts = { ...opts, unfold: true };
  const mediaDir = (opts.mediaDir ?? 'media').replace(/\/$/, '');
  const assets: MdAsset[] = [];
  const out: string[] = [];
  const para = (s?: string) => {
    if (s && s.trim()) out.push(mdText(s), '');
  };

  const image = (img: BeatImage | undefined, alt: string, caption?: string) => {
    if (!img?.data) return;
    const path = `${mediaDir}/${String(assets.length + 1).padStart(2, '0')}.${ext(img.mediaType)}`;
    assets.push({ path, bytes: Buffer.from(img.data, 'base64') });
    out.push(`![${mdText(alt)}](${path}${caption ? ` "${caption.replace(/"/g, "'")}"` : ''})`, '');
  };

  // Header and byline, as the viewer opens.
  const many = (a.sources?.length ?? 0) > 1;
  const by = [
    many ? `Reconstructed from ${a.sources.length} Claude Code sessions` : 'Reconstructed from a Claude Code session',
    a.context.span,
    a.session.models.map(modelName).join(', '),
    a.scope ? scopeLine(a.scope) : '',
    a.session.stillOpen ? 'still being written' : '',
  ].filter(Boolean);
  out.push(`# ${mdText(a.title)}`, '');
  para(a.standfirst);
  out.push(`*${by.map(mdText).join(' · ')}*`, '');

  // The ask.
  out.push('## The ask', '');
  para(a.context.situation || `The project is ${a.context.kind}, called ${a.context.project}. The work below happened ${a.context.span}. ${a.context.framing}`);
  if (a.context.trigger) out.push(`> **It started with ${mdText(a.context.opening)}:** ${mdText(a.context.trigger)}`, '');

  if (a.approach?.length) {
    out.push('## How it was approached', '');
    a.approach.forEach((st, i) => {
      const parts = [`**${mdText(st.step)}**`];
      if (st.why) parts.push(mdText(st.why));
      if (st.rejected) parts.push(`*Not taken: ${mdText(st.rejected)}*`);
      out.push(`${i + 1}. ${parts.join(' ')}`);
    });
    out.push('');
  }

  if (a.decomposition?.length) {
    out.push('## How the problem was broken down', '');
    a.decomposition.forEach((d, i) => {
      out.push(`${i + 1}. **${mdText(d.subproblem)}** ${mdText(d.whyFirst)}${d.seenIn ? ` *(milestone ${String(d.seenIn).padStart(2, '0')})*` : ''}`);
    });
    out.push('');
  }

  // The moments.
  for (const s of a.sections) section(s);

  if (a.tools?.length) {
    out.push('## The tools it reached for', '');
    for (const t of a.tools) {
      const what = t.what.charAt(0).toUpperCase() + t.what.slice(1).replace(/\.?$/, '.');
      out.push(`- **${mdText(t.name)}**: ${mdText(what)}${t.why ? ` ${mdText(t.why)}` : ''}`);
    }
    out.push('');
  }

  if (a.stuck?.length) {
    out.push('## Where it got stuck, and what it did', '');
    for (const x of a.stuck) out.push(`- **${mdText(x.problem)}** ${mdText(x.response)}${x.ended ? ` ${mdText(x.ended)}` : ''}`);
    out.push('');
  }

  if (a.decisions?.length && a.mode === 'deep') {
    out.push('## Decisions', '');
    a.decisions.forEach((d, i) => {
      out.push(`### ${i + 1}. ${mdText(d.oneLine ?? d.question)}`, '');
      out.push(`- **Question:** ${mdText(d.question)}`);
      if (d.options.length) out.push(`- **Options:** ${d.options.map(mdText).join('; ')}`);
      out.push(`- **Chosen:** ${mdText(d.chosen ?? 'no answer recorded')}`);
      if (d.consequence) out.push(`- **Consequence:** ${mdText(d.consequence)}`);
      out.push('');
    });
  } else if (a.decisions?.length) {
    out.push('## Where it stopped and asked', '');
    for (const d of a.decisions) {
      out.push(`- **${mdText(d.oneLine ?? d.question)}** Chosen: ${mdText(d.chosen ?? 'no answer recorded')}.${d.consequence ? ` ${mdText(d.consequence)}` : ''}`);
    }
    out.push('');
  }

  out.push('## What came out of it', '');
  if (a.context.lastAsk) out.push(`> **The last thing asked:** ${mdText(a.context.lastAsk)}`, '');
  para(a.outcome.closing);
  if (a.outcome.shellWrites) {
    para(`${plural(a.outcome.shellWrites, 'file')} ${a.outcome.shellWrites === 1 ? 'was' : 'were'} written straight from the shell${a.outcome.filesChanged > 0 ? `, besides ${plural(a.outcome.linesChanged, 'line')} changed in ${plural(a.outcome.filesChanged, 'file')} through the editor` : ''}. The line counts on this page only see the editor, so they understate the work.`);
  } else if (a.outcome.filesChanged > 0) {
    para(`${plural(a.outcome.linesChanged, 'line')} changed across ${plural(a.outcome.filesChanged, 'file')}.`);
  }
  if (a.outcome.shipped.length) {
    for (const t of a.outcome.shipped) out.push(`- ${mdText(t)}`);
    out.push('');
  }
  image(a.closingImage, 'The project at the end of this session', 'Where it stood when the session ended.');

  if (a.lessons?.length || a.takeaways.length) {
    out.push('## What to take away', '');
    if (a.lessons?.length) {
      for (const l of a.lessons) {
        const foot = [l.seenIn ? `milestone ${String(l.seenIn).padStart(2, '0')}` : '', l.withoutIt ? `without it: ${mdText(l.withoutIt)}` : '']
          .filter(Boolean)
          .join('; ');
        out.push(`- ${mdText(l.lesson)}${foot ? ` *(${foot})*` : ''}`);
      }
    } else {
      for (const t of a.takeaways) out.push(`- **${mdText(t.label)}** ${mdText(t.lesson)}`);
    }
    out.push('');
  }

  const questions = a.sections.filter((s) => s.predict);
  if (questions.length) {
    out.push('## Questions for discussion', '');
    out.push('*Each is answered by the milestone it comes from; ask it before reading that part.*', '');
    for (const s of questions) out.push(`- ${mdText(s.predict!)} *(milestone ${String(s.number).padStart(2, '0')})*`);
    out.push('');
  }

  if (a.glossary?.length) {
    out.push('## Words used here', '');
    out.push('*Plain meanings of the technical words on this page. These are general definitions written by the model, not facts taken from the session.*', '');
    for (const g of a.glossary) out.push(`- **${mdText(g.term)}**: ${mdText(g.meaning)}`);
    out.push('');
  }

  const writer = a.engine === 'heuristic' ? 'rules, offline' : `${a.session.models.map(modelName).join(', ') || 'a model'} through Claude Code`;
  out.push('---', '');
  out.push(`*Made with [makingof](https://github.com/rabahs/makingof) from a recording of the session. The prose was written by ${mdText(writer)}; quotes are copied from the session. ${plural(a.redactionCount ?? 0, 'replacement')} ${(a.redactionCount ?? 0) === 1 ? 'was' : 'were'} made by redaction before anything else read it.*`);

  function section(s: ArticleSection) {
    out.push(`## ${mdText(s.heading)}`, '');
    if (s.predict) out.push(`> **Before you read on:** ${mdText(s.predict)}`, '');
    if (s.aiSummary) {
      para(s.aiSummary);
      const pull = s.quote || s.narrative[0];
      if (pull) out.push(`> ${mdText(pull)}`, '>', '> — *in its own words*', '');
    } else {
      for (const p of s.narrative) para(p);
    }
    image(s.image, 'Screenshot taken during this step');
    if (s.technique) out.push(`*Technique: ${mdText(s.technique)}*`, '');
    if (s.tryIt) out.push(`**Try it yourself.** ${mdText(s.tryIt)}`, '');

    const more: string[] = [];
    if (s.bridge) more.push(`*Before this: ${mdText(s.bridge.charAt(0).toLowerCase() + s.bridge.slice(1))}*`, '');
    if (s.ask) more.push(`> **You asked:** ${mdText(s.ask)}`, '');
    if (s.howItWorked) more.push(`**How it was done.** ${mdText(s.howItWorked)}`, '');
    const cmds: KeyCommand[] = s.keyCommands ?? [];
    for (const c of cmds) {
      const label = [c.goal, c.plain && c.plain !== c.goal ? c.plain : '', c.took, c.failed ? 'failed' : ''].filter(Boolean).map((x) => mdText(String(x)).replace(/\.$/, ''));
      if (label.length) more.push(`*${label.join(' · ')}*`, '');
      more.push(fence(`$ ${c.command}${c.output ? `\n${c.output}` : ''}`, 'console'), '');
    }
    for (const l of s.lookups ?? []) more.push(`- Looked up (${mdText(l.service)}): ${mdText(l.what)}${l.answer ? ` → ${mdText(l.answer)}` : ''}`);
    if (s.lookups?.length) more.push('');
    if (s.change) {
      more.push(`**The change at the centre of this step:** \`${s.change.filePath.replace(/`/g, '')}\` (+${s.change.added} −${s.change.removed})`, '');
      if (s.codeExplained) more.push(mdText(s.codeExplained), '');
      if (s.change.hunk) {
        const lines = [...s.change.hunk.lines];
        if (s.change.hunkTruncated) lines.push(`… ${plural(s.change.hunkTruncated, 'more line')}`);
        more.push(fence(lines.join('\n'), 'diff'), '');
      }
    }
    if (more.length) {
      if (opts.unfold) out.push(...more);
      else out.push('<details>', '<summary>Show the details of this step</summary>', '', ...more, '</details>', '');
    }
  }

  const description = a.standfirst.replace(/\s+/g, ' ').trim();
  const frontmatter: MarkdownDoc['frontmatter'] = {
    title: a.title,
    description,
    date: a.session.endedAt.slice(0, 10),
    mode: a.mode ?? 'overview',
    project: a.context.project,
    generator: 'makingof',
  };
  return { title: a.title, description, frontmatter, body: `${out.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`, assets };
}

/** YAML front matter. Each value is written as JSON, which is valid YAML, so no library is needed. */
export function frontmatterBlock(fm: Record<string, unknown>): string {
  const lines = Object.entries(fm)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}: ${JSON.stringify(v)}`);
  return `---\n${lines.join('\n')}\n---\n`;
}

// ---------------------------------------------------------------- markdown → html

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const VIDEO = /\.(mp4|webm|mov|m4v)$/i;

function safeUrl(u: string): string {
  const url = u.trim();
  return /^(javascript|vbscript|data:text)/i.test(url) ? '#' : url;
}

/** Inline Markdown: code, links, images, strong, emphasis, backslash escapes. */
function inline(src: string): string {
  const slots: string[] = [];
  const keep = (html: string) => `\u0000${slots.push(html) - 1}\u0000`;
  let s = src
    .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, _f: string, code: string) => keep(`<code>${escapeHtml(code.trim())}</code>`))
    .replace(/\\([\\`*_{}[\]()#+\-.!<>|"])/g, (_, ch: string) => keep(escapeHtml(ch)))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, alt: string, url: string) =>
      VIDEO.test(url)
        ? keep(`<video src="${escapeHtml(safeUrl(url))}" controls muted playsinline preload="metadata" aria-label="${escapeHtml(alt)}"></video>`)
        : keep(`<img src="${escapeHtml(safeUrl(url))}" alt="${escapeHtml(alt)}" loading="lazy">`))
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text: string, url: string) => {
      const ext = /^https?:/i.test(url) ? ' rel="noopener"' : '';
      return keep(`<a href="${escapeHtml(safeUrl(url))}"${ext}>${inline(text)}</a>`);
    });
  s = escapeHtml(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w])_([^_\s][^_]*?)_(?!\w)/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => slots[Number(i)]);
}

/** The Markdown makingof writes, as HTML. Raw HTML blocks pass through unchanged. */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;
  const isBlank = (l: string) => !l.trim();

  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) { i++; continue; }

    const f = /^(`{3,}|~{3,})\s*([\w-]*)\s*$/.exec(line);
    if (f) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(f[1])) body.push(lines[i++]);
      i++;
      html.push(`<pre${f[2] ? ` class="lang-${f[2]}"` : ''}><code>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    const h = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      const id = h[2].toLowerCase().replace(/\\(.)/g, '$1').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60);
      html.push(`<h${level}${level > 1 && id ? ` id="${id}"` : ''}>${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }

    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { html.push('<hr>'); i++; continue; }

    // A raw HTML block runs to the next blank line (CommonMark's type 6/7 rule).
    if (/^\s*<\/?[a-zA-Z][\w-]*(\s|>|\/>|$)/.test(line)) {
      const block: string[] = [];
      while (i < lines.length && !isBlank(lines[i])) block.push(lines[i++]);
      html.push(block.join('\n'));
      continue;
    }

    if (/^\s*>/.test(line)) {
      const inner: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) inner.push(lines[i++].replace(/^\s*> ?/, ''));
      html.push(`<blockquote>${markdownToHtml(inner.join('\n'))}</blockquote>`);
      continue;
    }

    const li = /^(\s*)([-*+]|\d+\.)\s+/;
    if (li.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && (li.test(lines[i]) || (!isBlank(lines[i]) && /^\s{2,}\S/.test(lines[i])))) {
        if (li.test(lines[i])) items.push(lines[i].replace(li, ''));
        else items[items.length - 1] += ` ${lines[i].trim()}`;
        i++;
      }
      html.push(`<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }

    if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (l: string) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => inline(c.trim()));
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      html.push(`<div class="table"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }

    const p: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && !/^(#{1,6}\s|`{3,}|~{3,}|\s*>|\s*([-*+]|\d+\.)\s)/.test(lines[i]) && !/^\s*<\/?[a-zA-Z]/.test(lines[i])) p.push(lines[i++]);
    const text = p.join(' ');
    // An image or video alone in a paragraph is a figure; its title is the caption.
    const fig = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/.exec(text.trim());
    if (fig) {
      html.push(`<figure>${inline(`![${fig[1]}](${fig[2]})`)}${fig[3] ? `<figcaption>${inline(fig[3])}</figcaption>` : ''}</figure>`);
    } else html.push(`<p>${inline(text)}</p>`);
  }
  return html.join('\n');
}

// ---------------------------------------------------------------- the page

export interface StaticPageOptions {
  title: string;
  description: string;
  bodyHtml: string;
  /** Absolute URL of the page, when known; needed for share previews. */
  url?: string;
  /** Path or URL of the share image. */
  image?: string;
  lang?: string;
}

/** A complete page with no script: everything a reader, a search engine and a link preview need is in the file. */
export function staticPage(o: StaticPageOptions): string {
  const abs = (p?: string) => (p && o.url && !/^https?:/.test(p) ? new URL(p, o.url).href : p);
  const meta = [
    `<meta name="description" content="${escapeHtml(o.description)}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:title" content="${escapeHtml(o.title)}">`,
    `<meta property="og:description" content="${escapeHtml(o.description)}">`,
    o.url ? `<meta property="og:url" content="${escapeHtml(o.url)}">` : '',
    o.image ? `<meta property="og:image" content="${escapeHtml(abs(o.image) ?? '')}">` : '',
    `<meta name="twitter:card" content="${o.image ? 'summary_large_image' : 'summary'}">`,
    `<meta name="generator" content="makingof">`,
  ].filter(Boolean).join('\n');
  return `<!doctype html>
<html lang="${o.lang ?? 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(o.title)}</title>
${meta}
<style>
:root{--bg:#fbfaf7;--fg:#1d1f24;--soft:#5d6270;--rule:#dcdad3;--accent:#2b4f9e;--code:#f1efe9;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#121418;--fg:#e6e7ea;--soft:#9aa0ad;--rule:#2b2f37;--accent:#93b0ff;--code:#1b1e24;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:400 1.08rem/1.65 Georgia,"Times New Roman",serif;padding:2.5rem max(16px,env(safe-area-inset-left,0px)) 4rem max(16px,env(safe-area-inset-right,0px))}
main{max-width:44rem;margin:0 auto;overflow-wrap:anywhere}
pre,code{overflow-wrap:normal}
h1{font:700 clamp(1.9rem,5vw,2.7rem)/1.1 ui-sans-serif,system-ui,sans-serif;margin:0 0 1rem;text-wrap:balance}
h2{font:700 1.35rem/1.25 ui-sans-serif,system-ui,sans-serif;margin:2.6rem 0 .8rem;text-wrap:balance}
h3{font:600 1.1rem/1.3 ui-sans-serif,system-ui,sans-serif;margin:1.8rem 0 .6rem}
a{color:var(--accent)}
blockquote{margin:1.2rem 0;padding:.1rem 0 .1rem 1rem;border-left:3px solid var(--accent);color:var(--fg)}
blockquote p{margin:.4rem 0}
figure{margin:1.6rem 0}
img,video{display:block;max-width:100%;height:auto;border-radius:4px;background:#000}
figcaption{font:.85rem/1.45 ui-monospace,Menlo,monospace;color:var(--soft);margin-top:.5rem}
pre{background:var(--code);border:1px solid var(--rule);border-radius:4px;padding:.8rem 1rem;overflow-x:auto;font:.82rem/1.5 ui-monospace,Menlo,monospace}
code{font-family:ui-monospace,Menlo,monospace;font-size:.88em}
p code,li code{background:var(--code);padding:.05em .3em;border-radius:3px}
details{border:1px solid var(--rule);border-radius:4px;padding:.4rem .9rem;margin:1rem 0}
summary{cursor:pointer;font:600 .9rem/1.4 ui-sans-serif,system-ui,sans-serif;color:var(--soft)}
hr{border:0;border-top:1px solid var(--rule);margin:2.5rem 0 1.2rem}
hr+p{font-size:.88rem;color:var(--soft)}
.table{overflow-x:auto}table{border-collapse:collapse;font-size:.92rem}th,td{border-bottom:1px solid var(--rule);padding:.35rem .6rem;text-align:left}
mark{background:#ffe38a;color:#1d1f24;padding:0 .2em}
</style>
</head>
<body>
<main>
${o.bodyHtml}
</main>
</body>
</html>
`;
}
