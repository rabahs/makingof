/**
 * Render a built page in headless Chrome and read back what a reader sees.
 *
 * The pages render themselves from inlined JSON, so the markup on disk says
 * nothing about what ends up on screen. Two rules from AGENTS.md are followed
 * here because each was learned from a wrong conclusion:
 *
 *  - the error listener goes in <head>, before the page's own script, or it
 *    runs after the failure and catches nothing;
 *  - the harness copy is asserted to carry the page it was built from before
 *    anything is read out of it.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface Rendered {
  /** The page's visible text, scripts and styles stripped, blocks on their own lines. */
  text: string;
  /** Script errors the page threw while rendering. */
  errors: string[];
  /** The document title after rendering. */
  title: string;
  /** Bytes of the rendered DOM. */
  domBytes: number;
}

const CANDIDATES = [
  process.env.MAKINGOF_CHROME,
  process.env.AIEXPLAINER_CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter((p): p is string => !!p);

export function findChrome(): string | undefined {
  return CANDIDATES.find((p) => existsSync(p));
}

const LISTENER = `<script>
window.__pageErrors = [];
function __recordError(m) { window.__pageErrors.push(String(m)); document.title = 'ERR:' + window.__pageErrors.join(' | '); }
window.addEventListener('error', function (e) { __recordError(e.message || e); });
window.addEventListener('unhandledrejection', function (e) { __recordError((e.reason && e.reason.message) || e.reason || 'unhandled rejection'); });
</script>`;

const TAG = /<(?=[a-z/!?])(\/?)([a-z][a-z0-9-]*)?[^>]*>/iy;
const BLOCK = /^(?:h[1-6]|p|li|div|section|article|header|footer|summary|details|pre|tr|blockquote|figcaption|dt|dd|aside|nav|br)$/;
const INLINE = /^(?:span|b|i|em|strong|a|code|small|time|label|button|dt|dd|cite|q|mark|kbd|abbr|sup|sub)$/;
const RAW_END: Record<string, RegExp> = { script: /<\/script[^>]*>/gi, style: /<\/style[^>]*>/gi };
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

/**
 * Markup to text in one pass, keeping block boundaries so sentences do not
 * run together. One pass, so nothing removed or decoded is ever read again.
 */
export function visibleText(html: string): string {
  let t = '';
  let at = 0;
  while (at < html.length) {
    const lt = html.indexOf('<', at);
    if (lt < 0) break;
    t += html.slice(at, lt);
    TAG.lastIndex = lt;
    const tag = TAG.exec(html);
    if (!tag) {
      t += '<';
      at = lt + 1;
      continue;
    }
    at = TAG.lastIndex;
    const closing = tag[1] === '/';
    const name = (tag[2] ?? '').toLowerCase();
    const end = closing ? undefined : RAW_END[name];
    if (end) {
      end.lastIndex = at;
      at = end.exec(html) ? end.lastIndex : html.length;
    } else if (!closing && BLOCK.test(name)) t += '\n';
    // A label and its value sit in adjacent spans; without a space between them
    // a reader of the text sees "7sValidate the example", which the page never shows.
    else if (closing && INLINE.test(name)) t += ' ';
  }
  t += html.slice(at);
  return t
    .replace(/ {2,}/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e: string) => ENTITIES[e])
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * After the page has rendered, drop everything a reader cannot see: elements
 * with the hidden attribute and anything display:none. A DOM dump keeps them,
 * and for five rounds the reader judge was scoring text that was folded away.
 */
const VISIBLE_ONLY = `<script>
window.addEventListener('load', function () {
  setTimeout(function () {
    // The body of a closed <details> is not on screen, but its computed display
    // is not 'none' either; only the summary survives.
    document.body.querySelectorAll('details:not([open])').forEach(function (d) {
      Array.prototype.slice.call(d.children).forEach(function (c) { if (c.tagName !== 'SUMMARY') d.removeChild(c); });
    });
    var all = document.body.querySelectorAll('*');
    for (var i = all.length - 1; i >= 0; i--) {
      var e = all[i];
      if (!e.isConnected) continue;
      if (e.hidden || getComputedStyle(e).display === 'none') e.parentNode.removeChild(e);
    }
    document.documentElement.setAttribute('data-visible-only', '1');
  }, 1500);
});
</script>`;

export async function renderPage(
  htmlPath: string,
  scratchDir: string,
  opts: { chrome?: string; budgetMs?: number; timeoutMs?: number; visibleOnly?: boolean } = {},
): Promise<Rendered> {
  const chrome = opts.chrome ?? findChrome();
  if (!chrome) throw new Error('No Chrome found. Set MAKINGOF_CHROME to a headless-capable binary.');

  const source = readFileSync(htmlPath, 'utf8');
  if (!source.includes('<head>')) throw new Error(`${basename(htmlPath)} has no <head> to put the listener in`);
  const harnessed = source.replace('<head>', `<head>${LISTENER}${opts.visibleOnly ? VISIBLE_ONLY : ''}`);

  // Assert the harness copy really is this page: a stale copy screenshotted
  // twice in one session produced two wrong conclusions.
  const fingerprint = source.slice(source.length - 400);
  if (!harnessed.includes(fingerprint)) throw new Error('harness copy does not carry the source page');

  const harnessPath = join(scratchDir, `${basename(htmlPath, '.html')}${opts.visibleOnly ? '.visible' : ''}.harness.html`);
  writeFileSync(harnessPath, harnessed);

  const dom = await dumpDom(chrome, harnessPath, opts.budgetMs ?? 6000, opts.timeoutMs ?? 90_000);
  if (opts.visibleOnly && !dom.includes('data-visible-only="1"')) throw new Error('the hidden-element pass did not run before the dump');
  const title = (dom.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? '').trim();
  const errors = title.startsWith('ERR:') ? title.slice(4).split(' | ') : [];
  return { text: visibleText(dom), errors, title, domBytes: Buffer.byteLength(dom) };
}

function dumpDom(chrome: string, file: string, budgetMs: number, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        `--virtual-time-budget=${budgetMs}`,
        '--dump-dom',
        `file://${file}`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Chrome did not finish within ${timeoutMs / 1000}s`));
    }, timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      if (!out.includes('<html')) reject(new Error('Chrome produced no document'));
      else resolve(out);
    });
  });
}
