/**
 * Plain-English explanations of shell commands.
 *
 * The audience is someone who has never used a terminal. They do not need to
 * learn the flags; they need to understand what kind of move was just made and
 * why anyone would make it. So every explanation answers "what just happened"
 * in one sentence a non-programmer can read, and the raw command stays
 * available underneath for anyone who wants it.
 */

import type { Explanation, Intent } from './model.ts';

/**
 * Split a command line into the steps it actually runs.
 *
 * Quote-aware on purpose: a search pattern like "a\|b\|c" contains pipes that
 * are part of the argument, not separators, and splitting on them turns a
 * precise search into an unreadable fragment.
 */
function segments(command: string): string[] {
  const line = command.split('\n')[0];
  const out: string[] = [];
  let buf = '';
  let quote: string | null = null;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];

    if (ch === '\\') {
      buf += ch + (line[i + 1] ?? '');
      i++;
      continue;
    }
    if (quote) {
      buf += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&') {
      // Consume a doubled operator as one separator.
      if (line[i + 1] === ch) i++;
      out.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  out.push(buf);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Drop `cd somewhere` and `VAR=value` prefixes to reach the real verb. */
function meaningful(segs: string[]): string[] {
  const out: string[] = [];
  for (const raw of segs) {
    // A loop body arrives as `do <real command>`; strip that first.
    let s = raw.replace(/^(?:do|then|else)\s+/, '');
    // `NAME=$(real command)` hides the interesting part inside the parentheses.
    const sub = s.match(/^[A-Za-z_][A-Za-z0-9_]*=\$\((.+)\)?$/);
    if (sub) s = sub[1];
    // Strip a leading assignment used only to pass a setting to the real command.
    s = s.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+)+/, '');
    s = s.trim();
    if (!s) continue;
    if (/^(?:for|while|until)\s/.test(s)) continue;
    if (/^cd\s/.test(s)) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(s) && !/\s/.test(s.split('=')[1] ?? '')) continue;
    if (/^(?:echo|printf)\b/.test(s)) continue;
    if (/^(?:set|export|source|unset)\b/.test(s) || s === '.') continue;
    if (/^\.\s/.test(s)) continue;
    if (/^(?:true|false|:)$/.test(s)) continue;
    if (/^(?:do|done|then|fi|else|esac)$/.test(s)) continue;
    out.push(s);
  }
  return out;
}

function base(path: string): string {
  const clean = path.replace(/["']/g, '').replace(/\/+$/, '');
  const parts = clean.split('/');
  return parts[parts.length - 1] || clean;
}

/** First quoted string, or first search-pattern-looking argument. */
function quoted(s: string): string | undefined {
  const m = s.match(/"([^"]{2,240})"|'([^']{2,240})'/);
  if (!m) return undefined;
  const raw = (m[1] ?? m[2]).replace(/\s+/g, ' ').trim();
  if (!raw) return undefined;
  // A search often lists alternatives: name the first and count the rest.
  const alts = raw.split(/\\\||\|/).map((a) => a.trim()).filter(Boolean);
  if (alts.length > 1) {
    const first = clip(alts[0], 34);
    return `"${first}" and ${alts.length - 1} related term${alts.length > 2 ? 's' : ''}`;
  }
  return `"${clip(raw, 44)}"`;
}

function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s\\|]+$/, '')}…`;
}

/** Files or paths mentioned, prettified to their names. */
function paths(s: string): string[] {
  const out: string[] = [];
  // `~/` must be its own prefix: without the slash, a home-relative path
  // like ~/dev/work/play2.tcl matched nothing and files went unnamed.
  const re = /(?:^|\s)((?:~\/|\.{0,2}\/)?[\w.@+-]+(?:\/[\w.@*+-]+)*\.[A-Za-z0-9]{1,6})\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(base(m[1]));
  return [...new Set(out)];
}

function list(items: string[], max = 2): string {
  const shown = items.slice(0, max);
  if (items.length > max) return `${shown.join(' and ')} and ${items.length - max} more`;
  return shown.length === 2 ? shown.join(' and ') : shown[0] ?? '';
}

interface Matcher {
  test: RegExp;
  /** Higher wins when one command chains several steps. Default 2. */
  weight?: number;
  explain: (seg: string, all: string) => { headline: string; intent: Intent } | undefined;
}

const MATCHERS: Matcher[] = [
  // ---- searching the code ----
  {
    test: /^(?:grep|rg|ag)\b/,
    explain: (s) => {
      const term = quoted(s);
      const where = /--include|\s-r|\s-R/.test(s) ? 'the whole project' : list(paths(s)) || 'the code';
      return {
        headline: term ? `Searched ${where} for ${term}` : `Searched ${where} for a specific word`,
        intent: 'search',
      };
    },
  },
  {
    test: /^find\b/,
    explain: (s) => {
      const name = s.match(/-i?name\s+["']?([^"'\s]+)/);
      return {
        headline: name
          ? `Looked for files named like "${name[1]}"`
          : 'Looked through the folders for certain files',
        intent: 'search',
      };
    },
  },
  {
    test: /^(?:ls|tree)\b/,
    weight: 1,
    explain: (s) => ({
      headline: /\*/.test(s)
        ? 'Listed the files matching a pattern'
        : `Listed what is inside ${list(paths(s)) || 'the folder'}`,
      intent: 'search',
    }),
  },

  // ---- reading files ----
  {
    test: /^sed\s+-n/,
    explain: (s) => {
      const range = s.match(/'?(\d+),(\d+)p'?/);
      const file = list(paths(s)) || 'a file';
      return {
        headline: range
          ? `Read lines ${range[1]} to ${range[2]} of ${file}`
          : `Read part of ${file}`,
        intent: 'read',
      };
    },
  },
  {
    // `cat > file` is writing, not reading, and the first matcher to hit a
    // segment wins, so it must not claim a redirect.
    test: /^(?:cat|head|tail|less|more|bat)\b(?!\s*>)/,
    explain: (s) => {
      const file = list(paths(s)) || 'a file';
      const n = s.match(/-n?\s*(\d+)/);
      if (/^tail/.test(s)) {
        return { headline: `Read the end of ${file}${n ? `, the last ${n[1] === '1' ? 'line' : `${n[1]} lines`}` : ''}`, intent: 'read' };
      }
      if (/^head/.test(s)) {
        return { headline: `Read the start of ${file}${n ? `, the first ${n[1] === '1' ? 'line' : `${n[1]} lines`}` : ''}`, intent: 'read' };
      }
      return { headline: `Read ${file}`, intent: 'read' };
    },
  },
  {
    test: /^wc\b/,
    weight: 1,
    explain: (s) => ({ headline: `Counted the lines in ${list(paths(s)) || 'a file'}`, intent: 'read' }),
  },
  {
    // Ahead of the tool-specific matchers below: asking any program for its
    // version is a check, whatever the program is. Only when the flag is the
    // last word: `--version 2.0.3` is a value being passed, and a `-v` with
    // other arguments after it usually means verbose.
    test: /\s--version\s*$|^\S+\s+-v\s*$/,
    weight: 3,
    explain: (seg) => ({
      headline: `Checked which version of ${toolName(seg)} is installed`,
      intent: 'inspect',
    }),
  },
  {
    test: /^(?:diff|cmp)\b/,
    explain: (s) => ({ headline: `Compared ${list(paths(s), 2) || 'two files'} to see what differs`, intent: 'inspect' }),
  },

  // ---- version control ----
  {
    test: /^git\s+log/,
    explain: (s) => {
      const n = s.match(/-(\d+)\b/);
      return {
        headline: `Looked at the ${n ? `last ${n[1]} ` : 'recent '}changes made to this project`,
        intent: 'inspect',
      };
    },
  },
  { test: /^git\s+status/, explain: () => ({ headline: 'Checked which files have unsaved changes', intent: 'inspect' }) },
  { test: /^git\s+(?:diff|show)/, explain: () => ({ headline: 'Looked at exactly what changed in the code', intent: 'inspect' }) },
  { test: /^git\s+branch/, explain: () => ({ headline: 'Listed the parallel versions of the project', intent: 'inspect' }) },
  {
    test: /^git\s+add|^git\s+commit/,
    explain: (s) => ({
      headline: /commit/.test(s) ? 'Saved the changes as a permanent checkpoint' : 'Marked the changed files to be saved',
      intent: 'ship',
    }),
  },
  { test: /^git\s+push/, explain: () => ({ headline: 'Uploaded the saved work to the shared copy of the project', intent: 'ship' }) },
  {
    test: /^git\s+tag/,
    explain: (s) => {
      const name = s.match(/-a\s+(\S+)/);
      return { headline: `Labelled this checkpoint${name ? ` as "${name[1]}"` : ''}, so it can be found again`, intent: 'ship' };
    },
  },
  { test: /^git\s+(?:checkout|switch|restore|stash|revert|reset)/, explain: () => ({ headline: 'Moved the project back to a different state', intent: 'change' }) },

  // ---- running and building ----
  {
    test: /^(?:npm|npx|pnpm|yarn|bun)\b/,
    explain: (s) => {
      if (/\b(?:test|vitest|jest)\b/.test(s)) return { headline: 'Ran the automated tests', intent: 'verify' };
      if (/\blint\b/.test(s)) return { headline: 'Checked the code for style mistakes', intent: 'verify' };
      if (/\b(?:typecheck|tsc)\b/.test(s)) return { headline: 'Checked the code for type mistakes', intent: 'verify' };
      if (/\binstall\b/.test(s)) return { headline: 'Downloaded the outside code this project depends on', intent: 'other' };
      if (/\bbuild\b/.test(s)) return { headline: 'Assembled the project into something runnable', intent: 'build' };
      if (/\bpublish\b/.test(s)) return { headline: 'Published the package for others to use', intent: 'ship' };
      return { headline: 'Ran a project command', intent: 'run' };
    },
  },
  { test: /^(?:pytest|python\s+-m\s+pytest)\b/, explain: () => ({ headline: 'Ran the automated tests', intent: 'verify' }) },
  {
    // Also matches an interpreter run from a virtual environment by full path.
    test: /^(?:python3?|node|ruby|perl)\b|^\S*\/(?:python3?|node|ruby|perl)\b/,
    weight: 3,
    explain: (s) => ({
      headline: /<<\s*['"]?\w+/.test(s)
        ? 'Wrote and ran a small throwaway program to answer a question'
        : /-c\s/.test(s)
          ? 'Ran a one-line program to check something'
          : `Ran the program ${paths(s).find((p) => /\.(?:py|js|rb|pl)$/.test(p)) ?? 'it had written'}`,
      intent: 'run',
    }),
  },
  {
    // Anchored on purpose: the bare word also appears in paths being listed
    // and in `which godot`, neither of which starts a game.
    test: /^\S*[Gg]odot(?:\.app)?\b|--headless\b/,
    weight: 4,
    explain: (s) => ({
      headline: /--headless/.test(s)
        ? 'Ran the game with no window, so a script could test it automatically'
        : 'Started the game to look at it',
      intent: 'verify',
    }),
  },
  { test: /^(?:xcodebuild|xcrun\s+xcodebuild)\b/, explain: () => ({ headline: 'Built the iPhone version of the app', intent: 'build' }) },
  { test: /^xcrun\s+simctl/, explain: () => ({ headline: 'Controlled the simulated iPhone on this computer', intent: 'verify' }) },
  { test: /^adb\b/, explain: () => ({ headline: 'Talked to the connected Android phone', intent: 'verify' }) },
  { test: /^(?:\.\/)?gradlew\b/, explain: () => ({ headline: 'Built the Android version of the app', intent: 'build' }) },
  { test: /^fastlane\b/, explain: () => ({ headline: 'Ran the release pipeline for the app stores', intent: 'ship' }) },
  {
    test: /build_(?:android|ios|steam|web)|\bbuild\w*\.sh\b/,
    weight: 5,
    explain: (s) => ({
      headline: /--publish|--upload/.test(s)
        ? 'Built the app and sent it to the store for testing'
        : 'Built the app from the source code',
      intent: /--publish|--upload/.test(s) ? 'ship' : 'build',
    }),
  },
  {
    test: /^(?:bash|sh|zsh)\b|^[~./]?\S*\.(?:sh|bash|zsh)\b|^(?:tools|scripts|bin)\//,
    weight: 3,
    explain: (s) => {
      const name = paths(s).find((p) => /\.(?:sh|bash|zsh)$/.test(p));
      return {
        headline: name ? `Ran the helper script ${name}` : 'Ran a helper script it had written',
        intent: 'run',
      };
    },
  },
  { test: /^(?:docker|kubectl|gcloud|aws|firebase|vercel)\b/, explain: () => ({ headline: 'Worked with the servers this project runs on', intent: 'ship' }) },
  { test: /^curl\b|^wget\b/, explain: () => ({ headline: 'Asked another service on the internet for information', intent: 'inspect' }) },
  { test: /^open\b/, explain: (s) => ({ headline: `Opened ${list(paths(s)) || 'it'} to look at it`, intent: 'verify' }) },

  // ---- changing things ----
  { test: /^mkdir\b/, explain: () => ({ headline: 'Made a new folder', intent: 'change' }) },
  { test: /^(?:cp|rsync)\b/, explain: (s) => ({ headline: `Copied ${list(paths(s)) || 'a file'} somewhere else`, intent: 'change' }) },
  { test: /^mv\b/, explain: (s) => ({ headline: `Moved or renamed ${list(paths(s)) || 'a file'}`, intent: 'change' }) },
  { test: /^rm\b/, explain: (s) => ({ headline: `Deleted ${list(paths(s)) || 'a file'}`, intent: 'change' }) },
  { test: /^chmod\b|^chown\b/, explain: () => ({ headline: 'Changed who is allowed to use a file', intent: 'change' }) },
  {
    test: /^(?:cat|tee)\s*>|^cat\s+>/,
    weight: 4,
    explain: (s) => ({ headline: `Wrote a new file, ${list(paths(s)) || 'a script'}`, intent: 'change' }),
  },
  { test: /^(?:pkill|kill|killall)\b/, explain: () => ({ headline: 'Stopped a program that was still running', intent: 'other' }) },
  { test: /^(?:ps|top|lsof)\b/, explain: () => ({ headline: 'Checked what is currently running on the computer', intent: 'inspect' }) },
  { test: /^(?:which|type|command\s+-v|env|printenv)\b/, weight: 3, explain: () => ({ headline: 'Checked whether a tool is installed and where', intent: 'inspect' }) },
  { test: /^(?:stat|du|df)\b/, explain: (s) => ({ headline: `Checked the size and age of ${list(paths(s)) || 'a file'}`, intent: 'inspect' }) },
  { test: /^(?:sleep|wait)\b/, weight: 1, explain: () => ({ headline: 'Waited a moment for something else to finish', intent: 'other' }) },
];

/** A loop or conditional wrapper changes the shape of the sentence. */
function wrapper(command: string): string | undefined {
  if (/(?:^|[;&|]\s*)for\s+\w+\s+in\b/.test(command)) return 'for';
  if (/(?:^|[;&|]\s*)while\s/.test(command)) return 'while';
  return undefined;
}

/**
 * A `cat > file <<'EOF' … EOF` followed by a command that runs the file.
 *
 * Only the first line of a command is otherwise read, so a script written and
 * run in one go was explained as nothing but a file write — every dry run in
 * one session read as "Wrote a new file". The run is the point; the write is
 * how it got there.
 */
function heredocThenRun(command: string): { file: string; rest: string } | undefined {
  const lines = command.split('\n');
  const open = lines[0].match(/(?:^|[;&|]\s*)cat\s*>\s*(\S+)\s*<<-?\s*['"]?(\w+)['"]?/);
  if (!open) return undefined;
  const [, file, mark] = open;
  const close = lines.findIndex((l, i) => i > 0 && l.trim() === mark);
  if (close < 0) return undefined;
  const rest = lines.slice(close + 1).join('\n').trim();
  if (!rest) return undefined;
  return rest.includes(base(file)) ? { file, rest } : undefined;
}

/** Turn one shell command into a sentence a non-programmer can read. */
export function explainCommand(command: string, description?: string): Explanation {
  const first = (command ?? '').trim();
  if (!first) {
    return { headline: description || 'Ran a command', intent: 'other', steps: 0 };
  }

  const script = heredocThenRun(first);
  if (script) {
    const run = explainCommand(script.rest, description);
    return {
      ...run,
      headline: `Wrote and ran a small program, ${base(script.file)}`,
      intent: 'run',
      steps: (run.steps ?? 1) + 1,
    };
  }

  const loop = wrapper(first);
  const segs = meaningful(segments(first));
  const steps = segs.length;

  // Pick the most telling step, not simply the first: `ls && git log` is about
  // the history, and `grep … | head` is about the search.
  let best: { headline: string; intent: Intent; weight: number } | undefined;
  for (const seg of segs) {
    for (const m of MATCHERS) {
      if (!m.test.test(seg)) continue;
      const got = m.explain(seg, first);
      if (!got || !got.headline.trim()) continue;
      const weight = m.weight ?? 2;
      if (!best || weight > best.weight) best = { ...got, weight };
      break;
    }
  }

  if (loop && best) {
    const each = best.headline.charAt(0).toLowerCase() + best.headline.slice(1);
    return {
      headline: `For every file in a list: ${each}`,
      intent: best.intent,
      steps,
      looped: true,
    };
  }
  if (loop) {
    return { headline: 'Repeated the same step for every item in a list', intent: 'run', steps, looped: true };
  }
  if (best) return { headline: best.headline, intent: best.intent, steps };

  // Nothing matched. The model's own description beats a wrong guess.
  return {
    headline: description ? description : 'Ran a command in the terminal',
    intent: 'other',
    steps,
  };
}

/** The program a segment runs, for naming it in an explanation. */
function toolName(seg: string): string {
  const first = seg.trim().split(/\s+/)[0] ?? '';
  const name = (first.split('/').pop() ?? first).replace(/\.app$/, '');
  return name || 'the tool';
}

/** Group label shown above a run of commands with the same intent. */
export const INTENT_LABEL: Record<Intent, string> = {
  search: 'Looking for something',
  read: 'Reading the code',
  inspect: 'Checking the current state',
  run: 'Running something',
  build: 'Building the app',
  verify: 'Checking the work',
  change: 'Changing files',
  ship: 'Shipping it',
  other: 'Working',
};
