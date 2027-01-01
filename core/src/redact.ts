/**
 * Redaction / anonymization.
 *
 * Runs on every string before filtering, story building, or any model call, so
 * nothing downstream ever sees raw session content. Replacements are stable:
 * the same secret always maps to the same placeholder, which keeps the story
 * readable and makes reuse of one credential visible.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import type { RedactionEntry } from './model.ts';

export type RedactMode = 'off' | 'standard' | 'strict';

interface Rule {
  name: string;
  /** Placeholder prefix, e.g. KEY -> <KEY_1>. */
  tag: string;
  re: RegExp;
  modes: RedactMode[];
  /** Which capture group holds the secret; 0 means the whole match. */
  group?: number;
}

const STD: RedactMode[] = ['standard', 'strict'];
const STRICT_ONLY: RedactMode[] = ['strict'];

/**
 * Order matters: the most specific patterns run first so a private key block is
 * not shredded by the generic high-entropy pass.
 */
const RULES: Rule[] = [
  {
    name: 'private-key-block',
    tag: 'PRIVATE_KEY',
    re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    modes: STD,
  },
  { name: 'jwt', tag: 'JWT', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, modes: STD },
  { name: 'aws-access-key', tag: 'AWS_KEY', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, modes: STD },
  { name: 'gcp-api-key', tag: 'GCP_KEY', re: /\bAIza[0-9A-Za-z_-]{35}\b/g, modes: STD },
  { name: 'anthropic-key', tag: 'ANTHROPIC_KEY', re: /\bsk-ant-[0-9A-Za-z_-]{20,}\b/g, modes: STD },
  { name: 'openai-key', tag: 'OPENAI_KEY', re: /\bsk-(?:proj-)?[0-9A-Za-z_-]{20,}\b/g, modes: STD },
  { name: 'stripe-key', tag: 'STRIPE_KEY', re: /\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g, modes: STD },
  { name: 'github-token', tag: 'GITHUB_TOKEN', re: /\bgh[pousr]_[0-9A-Za-z]{30,}\b/g, modes: STD },
  { name: 'slack-token', tag: 'SLACK_TOKEN', re: /\bxox[abposr]-[0-9A-Za-z-]{10,}\b/g, modes: STD },
  {
    name: 'bearer-header',
    tag: 'BEARER',
    re: /\b(?:Authorization|authorization)\s*:\s*(?:Bearer|Basic|Token)\s+([^\s"'\\]+)/g,
    group: 1,
    modes: STD,
  },
  {
    // postgres://user:PASSWORD@host, https://user:PASSWORD@host: the password only.
    name: 'url-password',
    tag: 'SECRET',
    re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@"']+:([^\s/@"']{3,})@/gi,
    group: 1,
    modes: STD,
  },
  {
    // curl -u user:password, --user user:password.
    name: 'curl-user',
    tag: 'SECRET',
    re: /(?:^|\s)(?:-u|--user)[= ]["']?[^\s:"']+:([^\s"']{3,})/g,
    group: 1,
    modes: STD,
  },
  {
    name: 'cookie-header',
    tag: 'COOKIE',
    re: /\b(?:Set-Cookie|Cookie)\s*:\s*([^\n]{8,})/gi,
    group: 1,
    modes: STD,
  },
  {
    name: 'api-key-header',
    tag: 'SECRET',
    re: /\b(?:X-API-Key|X-Api-Key|X-Auth-Token|X-Api-Token|Api-Key|Private-Token|X-Goog-Api-Key)\s*:\s*["']?([^\s"']{6,})/gi,
    group: 1,
    modes: STD,
  },
  {
    // password: ..., "apiKey": "...", client_secret = ... — any case, YAML, JSON or code.
    name: 'kv-secret',
    tag: 'SECRET',
    // `db_password`, `stripe-secret`: the keyword may end a longer name.
    re: /(?<![A-Za-z0-9])[A-Za-z0-9_-]*?(?:password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|signing[_-]?key)["']?\s*[:=]\s*["']?([^\s"',;)}\]]{6,})/gi,
    group: 1,
    modes: STD,
  },
  { name: 'sendgrid-key', tag: 'SENDGRID_KEY', re: /\bSG\.[\w-]{22}\.[\w-]{43}\b/g, modes: STD },
  { name: 'twilio-sid', tag: 'TWILIO_ID', re: /\bAC[0-9a-f]{32}\b/g, modes: STD },
  { name: 'google-oauth-secret', tag: 'GOOGLE_SECRET', re: /\bGOCSPX-[\w-]{28}\b/g, modes: STD },
  {
    // KEY=..., SECRET=..., TOKEN=..., PASSWORD=..., with or without `export`.
    name: 'env-assignment',
    tag: 'SECRET',
    re: /\b[A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PASS|PWD|CREDENTIAL|ISSUER)[A-Z0-9_]*\s*=\s*["']?([^\s"'&;|)\n]{6,})/g,
    group: 1,
    modes: STD,
  },
  {
    // --api-key <value>, --token=<value> and friends.
    name: 'cli-secret-flag',
    tag: 'SECRET',
    re: /--(?:[a-z-]*(?:key|token|secret|password)[a-z-]*)[= ]["']?([^\s"'&;|)\n]{6,})/gi,
    group: 1,
    modes: STD,
  },
  {
    name: 'signing-key-file',
    tag: 'KEYFILE',
    re: /\b[\w./~-]*(?:AuthKey_[\w-]+|[\w-]+)\.(?:p8|pem|p12|jks|keystore)\b/g,
    modes: STD,
  },
  { name: 'email', tag: 'EMAIL', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, modes: STD },
  {
    // +1 415 555 0100, (415) 555-0100, 415-555-0100: separators required, so
    // dates and version numbers survive.
    name: 'phone',
    tag: 'PHONE',
    re: /(?<![\w.])(?:\+\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g,
    modes: STD,
  },
  {
    name: 'ipv4',
    tag: 'IP',
    // Skip 0.x and 127.x so localhost and version-like strings survive.
    re: /\b(?!0\.|127\.)(?:\d{1,3}\.){3}\d{1,3}\b/g,
    modes: STD,
  },
  {
    // A UUID is only sensitive when it sits next to credential vocabulary.
    name: 'credential-uuid',
    tag: 'ISSUER',
    re: /(?:issuer|key|secret|token|api|account|client|tenant|org)[\w_ -]{0,20}["'`: =]{1,4}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi,
    group: 1,
    modes: STD,
  },
  { name: 'uuid', tag: 'UUID', re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, modes: STRICT_ONLY },
  { name: 'long-number', tag: 'NUM', re: /\b\d{8,}\b/g, modes: STRICT_ONLY },
];

/** An absolute filesystem path with at least two segments. */
const ABS_PATH = /(?<![\w~])\/(?:[\w.@+-]+\/)+[\w.@+-]+/g;
/** Paths that are the same on every machine and identify nobody. */
const SYSTEM_PATH = /^\/(?:usr|bin|sbin|etc|opt|var|dev|System|Library|Applications|tmp|private\/(?:tmp|var))\b/;

/** Tokens that look like credentials because of their character mix. */
const ENTROPY_CANDIDATE = /\b[A-Za-z0-9_-]{20,}\b/g;

function shannonEntropy(s: string): number {
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** Words that are long and mixed-case but are not secrets. */
const ENTROPY_ALLOW = /^(?:[a-z]+(?:[A-Z][a-z]+)+|[A-Za-z]+(?:_[A-Za-z]+)+|[A-Za-z]+(?:-[A-Za-z]+)+)$/;

export interface RedactorOptions {
  mode: RedactMode;
  /** Extra literal terms to replace (name, company, bundle ids, hostnames). */
  terms?: string[];
  /** Project root, so its own paths stay readable. */
  projectPath?: string;
}

export class Redactor {
  readonly mode: RedactMode;
  private counters = new Map<string, number>();
  private assigned = new Map<string, string>();
  private hits = new Map<string, { rule: string; placeholder: string; count: number; sample: string }>();
  private known: Array<{ literal: string; placeholder: string }> = [];
  private literals: Array<{ re: RegExp; tag: string; name: string }> = [];
  private projectPath?: string;

  constructor(opts: RedactorOptions) {
    this.mode = opts.mode;
    this.projectPath = opts.projectPath;
    if (this.mode === 'off') return;

    const home = homedir();
    const user = userInfo().username;

    // Home path first: it is a prefix of many other paths.
    this.literals.push({ re: literalRe(home), tag: '~', name: 'home-path' });
    if (user.length >= 3) this.literals.push({ re: literalRe(user), tag: '<user>', name: 'username' });
    (opts.terms ?? []).forEach((term, i) => {
      if (term.trim().length >= 3) {
        // Numbered, never named: the report ships inside the page. Matched
        // without regard to case: "acme" in the list must catch the
        // "Acme LLC" in a commit message, which it once did not.
        this.literals.push({ re: literalRe(term.trim(), true), tag: '<redacted>', name: `term-${i + 1}` });
      }
    });
  }

  /**
   * Learn what the secrets are without producing output or counting hits.
   *
   * Secrets leak in prose as often as in commands: a key caught in
   * `export API_KEY=abc` may reappear as "the key is abc" a page later, where
   * no pattern matches it. Running this over the session first means the
   * second pass can replace every known secret wherever it appears.
   */
  learn(input: string | undefined): void {
    if (this.mode === 'off' || !input) return;
    for (const rule of RULES) {
      if (!rule.modes.includes(this.mode)) continue;
      rule.re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rule.re.exec(input))) {
        const g = rule.group ?? 0;
        const secret = g === 0 ? m[0] : m[g];
        // Short tokens are only worth learning when a rule names them a
        // secret; that is exactly the case a bare pattern match would miss.
        if (!secret || secret.length < 6 || isPlaceholder(secret)) continue;
        this.remember(rule.tag, secret);
        if (m.index === rule.re.lastIndex) rule.re.lastIndex++;
      }
    }
  }

  /** Record a secret so later passes replace it on sight, anywhere. */
  private remember(tag: string, secret: string): void {
    const key = `${tag}:${secret}`;
    if (this.assigned.has(key)) return;
    this.placeholderFor(tag, secret);
    this.known.push({ literal: secret, placeholder: this.assigned.get(key) as string });
    // Longest first, so a key is not half-replaced by a shorter substring.
    this.known.sort((a, b) => b.literal.length - a.literal.length);
  }

  /** Redact one string. Safe to call on anything, including undefined. */
  text<T extends string | undefined>(input: T): T {
    if (input === undefined || input === null) return input;
    if (this.mode === 'off' || typeof input !== 'string' || !input) return input;
    let out: string = input;

    // Anything already known to be a secret goes first, in every context.
    for (const k of this.known) {
      const parts = out.split(k.literal);
      if (parts.length === 1) continue;
      for (let i = 1; i < parts.length; i++) this.note('known-secret', k.placeholder, k.literal);
      out = parts.join(k.placeholder);
    }

    // Literal identity replacements are plain substitutions, not placeholders,
    // because `~` and `<user>` read better than `<PATH_1>`.
    for (const lit of this.literals) {
      out = out.replace(lit.re, () => {
        this.note(lit.name, lit.tag, lit.tag);
        return lit.tag;
      });
    }

    for (const rule of RULES) {
      if (!rule.modes.includes(this.mode)) continue;
      out = out.replace(rule.re, (match, ...rest) => {
        const g = rule.group ?? 0;
        const secret = g === 0 ? match : (rest[g - 1] as string | undefined);
        if (!secret || isPlaceholder(secret)) return match;
        const placeholder = this.placeholderFor(rule.tag, secret);
        this.note(rule.name, placeholder, secret);
        return g === 0 ? placeholder : match.replace(secret, placeholder);
      });
    }

    if (this.mode === 'strict') out = this.strictPaths(out);

    out = out.replace(ENTROPY_CANDIDATE, (token) => {
      if (token.startsWith('<') || isPlaceholder(token) || ENTROPY_ALLOW.test(token)) return token;
      const hasUpper = /[A-Z]/.test(token);
      const hasLower = /[a-z]/.test(token);
      const hasDigit = /\d/.test(token);
      if (!(hasDigit && (hasUpper || hasLower))) return token;
      if (shannonEntropy(token) < 4.0) return token;
      const placeholder = this.placeholderFor('SECRET', token);
      this.note('high-entropy', placeholder, token);
      return placeholder;
    });

    return out as T;
  }

  /**
   * Strict mode also hides absolute paths outside the project: a directory
   * tree says who someone is and what else they work on. System paths stay,
   * because they identify nobody and make commands unreadable when removed.
   */
  private strictPaths(input: string): string {
    return input.replace(ABS_PATH, (match) => {
      if (SYSTEM_PATH.test(match)) return match;
      if (this.projectPath && match.startsWith(this.projectPath)) return match;
      const placeholder = this.placeholderFor('PATH', match);
      this.note('abs-path', placeholder, match);
      return placeholder;
    });
  }

  private placeholderFor(tag: string, secret: string): string {
    const key = `${tag}:${secret}`;
    const existing = this.assigned.get(key);
    if (existing) return existing;
    const n = (this.counters.get(tag) ?? 0) + 1;
    this.counters.set(tag, n);
    const placeholder = `<${tag}_${n}>`;
    this.assigned.set(key, placeholder);
    return placeholder;
  }

  private note(rule: string, placeholder: string, sample: string): void {
    const key = `${rule}|${placeholder}`;
    const cur = this.hits.get(key);
    if (cur) cur.count++;
    else this.hits.set(key, { rule, placeholder, count: 1, sample: maskSample(sample) });
  }

  report(): RedactionEntry[] {
    return [...this.hits.values()].sort((a, b) => b.count - a.count);
  }

  get total(): number {
    let n = 0;
    for (const h of this.hits.values()) n += h.count;
    return n;
  }
}

/**
 * Describe a redacted value without quoting any of it. The report is written
 * to disk beside the page; four leading characters of a key were enough to
 * tell which credential had leaked, which is more than a report should say.
 */
function maskSample(s: string): string {
  return `${s.length} chars`;
}

/** A value we already replaced must not be replaced again by a later rule. */
function isPlaceholder(s: string): boolean {
  return /^<[A-Z_]+_\d+>$/.test(s) || s === '<user>' || s === '<redacted>';
}

function literalRe(s: string, anyCase = false): RegExp {
  return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), anyCase ? 'gi' : 'g');
}

/** Load the user's extra redaction terms, if the file exists. */
export function loadTerms(path: string): string[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as
      | string[]
      | { terms?: string[] };
    const terms = Array.isArray(parsed) ? parsed : (parsed.terms ?? []);
    return terms.filter((t): t is string => typeof t === 'string');
  } catch (err) {
    // A typo here used to switch every user term off without a word.
    throw new Error(`${path} is not valid JSON, so no user terms would be redacted: ${err instanceof Error ? err.message : String(err)}`);
  }
}
