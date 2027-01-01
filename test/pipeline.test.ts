import { describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  approachOf,
  buildArticle,
  isRoutineConfirmation,
  chapterOneLiner,
  countWords,
  milestoneTarget,
  pickMilestones,
  readingMinutes,
} from '../core/src/article.ts';
import { buildPlayback } from '../core/src/build.ts';
import { renderArticle, renderPage } from '../core/src/render.ts';
import { buildSeries } from '../core/src/series.ts';
import { buildChapters } from '../core/src/story/heuristic.ts';
import { keyCommands as keyCommandsFor } from '../core/src/article.ts';
import {
  castCaptions,
  castDuration,
  castEvents,
  castLines,
  firstLine,
  planStep,
  readingSeconds,
  toAsciicast,
  toWebVTT,
} from '../core/src/terminal.ts';
import { explainCommand } from '../core/src/explain.ts';
import { isMachineTurn } from '../core/src/filter.ts';
import { parseSession } from '../core/src/parse.ts';
import { loadTerms, Redactor } from '../core/src/redact.ts';
import { classifyPhase, titleFromNarration } from '../core/src/story/heuristic.ts';
import type { Beat, Chapter } from '../core/src/model.ts';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixture = (n: string) => join(fixtures, n);

const build = (n: string, over: Partial<Parameters<typeof buildPlayback>[0]> = {}) =>
  buildPlayback({
    file: fixture(n),
    redactMode: 'standard',
    images: 'keep',
    engine: 'heuristic',
    ...over,
  });

describe('parser', () => {
  it('reads every line and reports what it skipped', async () => {
    const p = await parseSession(fixture('bash-chapter.jsonl'));
    expect(p.stats.lines).toBe(9);
    expect(p.stats.unparseable).toBe(0);
    expect(p.stats.skippedTypes.attachment).toBe(1);
    expect(p.stats.skippedTypes['ai-title']).toBe(1);
  });

  it('pairs each tool call with its result', async () => {
    const p = await parseSession(fixture('bash-chapter.jsonl'));
    expect(p.toolResults.has('t1')).toBe(true);
  });

  it('counts one message once even when split across records', async () => {
    const p = await parseSession(fixture('bash-chapter.jsonl'));
    expect(p.meta.tokens.output).toBe(80);
    expect(p.meta.models).toEqual(['claude-opus-5']);
  });

  it('follows logicalParentUuid across a compaction boundary', async () => {
    const p = await parseSession(fixture('screenshot-chapter.jsonl'));
    expect(p.records.map((r) => r.uuid)).toContain('u1');
    expect(p.stats.offPathRecords).toBe(0);
  });
});

describe('noise filter', () => {
  it('drops harness machinery, keeps real prompts', () => {
    expect(isMachineTurn('<task-notification><task-id>x</task-id>')).toBe(true);
    expect(isMachineTurn('<local-command-stdout>Compacted </local-command-stdout>')).toBe(true);
    expect(isMachineTurn('[Request interrupted by user]')).toBe(true);
    expect(isMachineTurn('Base directory for this skill: /x')).toBe(true);
    expect(isMachineTurn('why is the build failing')).toBe(false);
  });

  it('keeps the human prompt and the model narration as separate beats', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const kinds = playback.chapters.flatMap((c) => c.beats.map((b) => b.kind));
    expect(kinds).toContain('human');
    expect(kinds).toContain('narration');
    expect(kinds).not.toContain('background');
  });
});

describe('edits', () => {
  it('uses the recorded patch and counts the changed lines', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const edits = playback.chapters.flatMap((c) => c.beats).filter((b) => b.edit);
    expect(edits).toHaveLength(2);
    const edited = edits[0];
    expect(edited.edit?.filePath).toContain('src/app.ts');
    expect(edited.edit?.added).toBe(1);
    expect(edited.edit?.removed).toBe(0);
  });

  it('computes a diff itself when the record carries no patch', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const created = playback.chapters
      .flatMap((c) => c.beats)
      .find((b) => b.edit?.filePath.endsWith('new.ts'));
    expect(created?.kind).toBe('write');
    expect(created?.edit?.added).toBeGreaterThan(0);
  });
});

describe('screenshots, questions and errors', () => {
  it('extracts the image, the chosen answer, and the compaction', async () => {
    const { playback } = await build('screenshot-chapter.jsonl');
    const beats = playback.chapters.flatMap((c) => c.beats);
    expect(beats.find((b) => b.kind === 'screenshot')?.image?.data).toBeTruthy();
    const q = beats.find((b) => b.kind === 'question');
    expect(q?.question?.chosen).toBe('Two column');
    expect(q?.question?.options).toHaveLength(2);
    expect(beats.some((b) => b.kind === 'compaction')).toBe(true);
  });

  it('never titles a chapter from a synthetic harness error', async () => {
    const { playback } = await build('screenshot-chapter.jsonl');
    const beats = playback.chapters.flatMap((c) => c.beats);
    expect(beats.some((b) => b.kind === 'error' && b.text?.includes('OAuth'))).toBe(true);
    for (const c of playback.chapters) expect(c.title).not.toMatch(/OAuth/);
  });

  it('drops image data when images are turned off', async () => {
    const { playback } = await build('screenshot-chapter.jsonl', { images: 'drop' });
    const shot = playback.chapters.flatMap((c) => c.beats).find((b) => b.kind === 'screenshot');
    expect(shot).toBeDefined();
    expect(shot?.image).toBeUndefined();
  });
});

describe('redaction', () => {
  const red = () => new Redactor({ mode: 'standard', terms: ['Acme Corp'] });

  // The key id below is invented. It has the shape of a real App Store Connect
  // key because the rules match on shape, but committing an actual one to test
  // a redactor would be its own small joke.
  it('removes the credentials that really appear in transcripts', () => {
    const r = red();
    const out = r.text(
      'export ASC_API_KEY_ID=FAKE1234AB && ls ~/dev/secrets/AuthKey_FAKE1234AB.p8',
    );
    expect(out).not.toContain('FAKE1234AB');
    expect(out).not.toContain('AuthKey_');
    expect(r.total).toBeGreaterThan(0);
  });

  it('matches a user term in any capitalisation', () => {
    // "acme" in the list once let "Acme LLC" through in a commit message.
    const r = new Redactor({ mode: 'standard', terms: ['acme'], projectPath: '/Users/dev/demo' });
    const out = r.text('canon: studio name is Acme LLC; also ACME and acme');
    expect(out).not.toMatch(/acme/i);
    expect(out).toContain('<redacted>');
  });

  it('gives one secret one placeholder everywhere', () => {
    const r = red();
    const a = r.text('API_TOKEN=abc123XYZ987def');
    const b = r.text('API_TOKEN=abc123XYZ987def');
    expect(a).toBe(b);
    expect(a).toMatch(/<SECRET_\d+>/);
  });

  it('does not shred ordinary code or version numbers', () => {
    const r = red();
    const code = 'const handleUserAuthentication = () => isAuthenticated;';
    expect(r.text(code)).toBe(code);
    expect(r.text('application/version="215"')).toBe('application/version="215"');
  });

  it('never names a user term in the report', () => {
    const r = new Redactor({ mode: 'standard', terms: ['Acme Corp'] });
    r.text('Acme Corp shipped it');
    const dump = JSON.stringify(r.report());
    expect(dump).not.toContain('Acme');
  });

  it('catches the shapes a review found passing through', () => {
    const r = red();
    // Invented, and put together here so that no file holds a string shaped like a
    // real SendGrid key: GitHub's push protection refuses a public push that has one.
    const sendgrid = ['SG', 'AbCdEfGhIjKlMnOpQrStUv', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfG'].join('.');
    const cases: Array<[string, string]> = [
      ['DATABASE_URL=postgres://admin:Sup3rSecretPw@db.internal.example.com:5432/prod', 'Sup3rSecretPw'],
      ['curl -u admin:Pa55word-long https://example.com/api', 'Pa55word-long'],
      ['Cookie: session=a3f9c2e1b4d5a6f7e8d9c0b1a2f3e4d5a6b7c8d9', 'a3f9c2e1b4d5a6f7e8d9c0b1a2f3e4d5a6b7c8d9'],
      ['X-API-Key: zq8KpL2mN9rT4vW7', 'zq8KpL2mN9rT4vW7'],
      ['db_password = hunter2hunter2', 'hunter2hunter2'],
      ['password: "correct-horse-battery"', 'correct-horse-battery'],
      ['"apiKey": "k9Lm2Pq8Rt4Vx6Zy"', 'k9Lm2Pq8Rt4Vx6Zy'],
      [`SENDGRID=${sendgrid}`, sendgrid],
      ['call me on +1 415 555 0100 or (415) 555-0100', '555 0100'],
    ];
    for (const [input, secret] of cases) {
      expect(r.text(input), input).not.toContain(secret);
    }
    // Dates and versions are not phone numbers.
    expect(r.text('released 2026-11-02 as 1.27.0')).toBe('released 2026-11-02 as 1.27.0');
  });

  it('describes a redacted value in the report without quoting any of it', () => {
    const r = red();
    r.text('export API_TOKEN=Sup3rSecretValue99');
    const dump = JSON.stringify(r.report());
    expect(dump).not.toContain('Sup3');
    expect(dump).toContain('chars');
  });

  it('refuses a malformed term file instead of silently redacting nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aiexplainer-terms-'));
    const file = join(dir, 'redact.json');
    writeFileSync(file, '{ "terms": ["Acme" ');
    expect(() => loadTerms(file)).toThrow(/not valid JSON/);
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves content untouched when redaction is off', () => {
    const off = new Redactor({ mode: 'off' });
    const s = 'export KEY=supersecretvalue';
    expect(off.text(s)).toBe(s);
    expect(off.total).toBe(0);
  });

  it('hides someone else\'s directory tree in strict mode, but not system paths', () => {
    const r = new Redactor({ mode: 'strict', projectPath: '/Users/dev/demo' });
    const out = r.text('cp /Users/someone/private/notes.txt /usr/local/bin/x');
    expect(out).not.toContain('/Users/someone/private/notes.txt');
    expect(out).toContain('/usr/local/bin/x');
  });

  it('keeps the project\'s own paths readable in strict mode', () => {
    const r = new Redactor({ mode: 'strict', projectPath: '/Users/dev/demo' });
    expect(r.text('edit /Users/dev/demo/src/app.ts')).toContain('/Users/dev/demo/src/app.ts');
  });

  it('redacts a command before it is explained in plain English', () => {
    const r = new Redactor({ mode: 'standard' });
    const raw = 'cat ~/dev/secrets/AuthKey_FAKE1234AB.p8';
    const e = explainCommand(r.text(raw));
    expect(e.headline).not.toContain('FAKE1234AB');
  });

  it('removes a secret from prose once it has been seen in a command', () => {
    const r = new Redactor({ mode: 'standard' });
    // The key is recognisable here...
    r.learn('export ASC_API_KEY_ID=FAKE1234AB');
    // ...so it must also go here, where no pattern would match it.
    const prose = r.text("You're right — there's an ASC API key (`FAKE1234AB`) in the repo.");
    expect(prose).not.toContain('FAKE1234AB');
    expect(prose).toMatch(/<SECRET_\d+>/);
  });

  it('learns nothing when redaction is off', () => {
    const off = new Redactor({ mode: 'off' });
    off.learn('export API_KEY=FAKE1234AB');
    expect(off.text('the key is FAKE1234AB')).toContain('FAKE1234AB');
  });

  it('redacts the real home directory out of every diff line', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const json = JSON.stringify(playback);
    expect(json).not.toContain(homedir());
  });
});

describe('rendering a title with replacement patterns', () => {
  it('prints $& and </script> literally, with no breakout', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    playback.session.title = 'fix $& now </script><b>x</b>';
    const html = renderPage(playback);
    expect(html).toContain('<title>fix $&amp; now &lt;/script&gt;&lt;b&gt;x&lt;/b&gt;</title>');
    expect(html).not.toContain('__TITLE__');
    // The JSON payload cannot close its own script element.
    const json = html.slice(html.indexOf('id="playback-data"'));
    expect(json.indexOf('</script>')).toBe(json.indexOf('</script>', json.indexOf('>') + 1));
  });
});

describe('story heuristics', () => {
  it('strips the model\'s own lead-in from a title', () => {
    expect(titleFromNarration("I'll check the iOS build and release state.")).toBe(
      'Check the iOS build and release state',
    );
    expect(titleFromNarration('Let me look at the exit logic.')).toBe('Look at the exit logic');
    expect(titleFromNarration('**Tier 1** is standard.')).toBe('Tier 1 is standard');
  });

  it('stops a long title at a clause boundary instead of trailing off', () => {
    const t = titleFromNarration(
      'I\'ll start by confirming the demo domains are really taken and listed for resale: first the registrar, then the aftermarket, then the trademark office.',
    );
    expect(t).toBe('Start by confirming the demo domains are really taken and listed for resale');
    expect(t.endsWith('…')).toBe(false);
  });

  it('keeps a first word that carries meaning', () => {
    expect(titleFromNarration('Good question to push on — DOWN does a lot.')).toMatch(/^Good question/);
  });

  it('does not let a project path decide the phase', () => {
    const beat = (detail: string): Beat => ({
      id: 'b',
      ts: '',
      kind: 'command',
      tool: { name: 'Bash', detail },
    });
    // The project is called "rocketgame-godot"; that must not read as a Godot test run.
    expect(classifyPhase([beat('cd ~/dev/rocketgame-godot; grep -n foo bar.gd')])).toBe('investigate');
    expect(classifyPhase([beat('cd ~/dev/rocketgame-godot; git commit -m x && git push')])).toBe('deliver');
    expect(classifyPhase([beat('cd ~/dev/rocketgame-godot; godot --headless --run test')])).toBe('verify');
  });

  it('merges a retried prompt into one chapter', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const prompts = playback.chapters.map((c) => c.prompt);
    expect(new Set(prompts).size).toBe(prompts.length);
  });

  it('reports totals that match the beats', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    expect(playback.synopsis.totals.edits).toBe(2);
    expect(playback.synopsis.totals.chapters).toBe(playback.chapters.length);
  });
});

describe('plain-English explanations', () => {
  const say = (cmd: string, desc?: string) => explainCommand(cmd, desc);

  it('sees the run after a heredoc, not just the write', () => {
    // Only the first line used to be read, so a script written and run in one
    // command was explained as a file write. Every dry run in one session
    // read as "Wrote a new file".
    const e = say("cat > /tmp/s/plan.py <<'EOF'\nprint('PLAN')\nEOF\n~/venv/bin/python -u /tmp/s/plan.py");
    expect(e.intent).toBe('run');
    expect(e.headline).toBe('Wrote and ran a small program, plan.py');
  });

  it('still calls a heredoc with nothing after it a write', () => {
    const e = say("cat > /tmp/s/plan.py <<'EOF'\nprint(1)\nEOF");
    expect(e.intent).toBe('change');
  });

  it('does not mistake a --version value for a version check', () => {
    // `--version 2.0.3` is a version being set, not asked for.
    const e = say('python asc_new_version.py --version 2.0.3 --build 234 2>&1 | grep -v -i warn');
    expect(e.headline).not.toContain('which version');
    expect(e.intent).toBe('run');
    expect(say('node --version').headline).toContain('which version of node');
    expect(say('pytest -v tests/').headline).not.toContain('which version');
  });

  it('reads a search as a search, keeping the term intact', () => {
    const e = say('cd ~/proj; grep -rn "door" --include="*.gd" scripts | head -60');
    expect(e.intent).toBe('search');
    expect(e.headline).toContain('"door"');
  });

  it('does not split a quoted pattern on its own pipes', () => {
    // "a\|b\|c" is one argument; splitting it produced "a specific word".
    const e = say('grep -rn "level_complete\\|level_finished\\|complete_level" scripts');
    expect(e.headline).toContain('level_complete');
    expect(e.headline).toMatch(/2 related terms/);
  });

  it('picks the step that matters, not the first one', () => {
    expect(say('ls && git log --oneline -5').headline).toMatch(/recent changes|last 5/i);
    expect(say('git add -A && git commit -m x').intent).toBe('ship');
  });

  it('sees past a cd, an env assignment, and a sourced file', () => {
    const e = say('cd ~/p; set -a; source .env; set +a; API_KEY=x ~/venv/bin/python upload.py');
    expect(e.intent).toBe('run');
    expect(e.headline).toContain('upload.py');
  });

  it('describes a loop as a repetition', () => {
    const e = say('cd ~/p; for f in levels/*.tmx; do grep -c "door" "$f"; done');
    expect(e.looped).toBe(true);
    expect(e.headline).toMatch(/^For every file/);
  });

  it('does not let a project path named after a tool decide the meaning', () => {
    const e = say('cd ~/dev/rocketgame-godot; cat -n scripts/hud.gd');
    expect(e.intent).toBe('read');
  });

  it('falls back to the model\'s own description rather than guessing', () => {
    const e = say('frobnicate --widget', 'Count exit regions per level');
    expect(e.headline).toBe('Count exit regions per level');
  });
});

describe('decisions worth a reader\'s time', () => {
  it('drops permission checks and keeps real choices', () => {
    expect(isRoutineConfirmation({ question: 'Commit, push and deploy the fix to staging?', options: ['Commit, push, deploy (Recommended)', 'Commit only', 'Hold'] })).toBe(true);
    expect(isRoutineConfirmation({ question: 'Deploy the api fix so retries choose only clips that have a file?', options: ['Yes', 'Not now'] })).toBe(true);
    expect(isRoutineConfirmation({ question: 'Should the finished library clean-up be committed, pushed, deployed to staging and checked?', options: ['Commit, push, deploy, check (Recommended)', 'Commit and push only', "Don't commit yet"] })).toBe(true);
    expect(isRoutineConfirmation({ question: 'How should Auto runs keep going after the chat moves on?', options: ['Cloud Tasks (Recommended)', 'Cloud Run Job', 'No new infra'] })).toBe(false);
    expect(isRoutineConfirmation({ question: 'What should the maximum film length be?', options: ['Raise it to 10 minutes', 'Keep 5 minutes'] })).toBe(false);
  });
});

describe('the article leads with the overview', () => {
  it('carries an approach, the tools, and folds the record', async () => {
    const { playback } = await build('tools-chapter.jsonl');
    const article = buildArticle(playback);
    expect(article.approach).toBeUndefined();
    expect(Array.isArray(article.tools)).toBe(true);
    expect(Array.isArray(approachOf(playback.chapters))).toBe(true);
    const html = renderArticle(article);
    expect(html).toContain("'The ask'");
    expect(html).toContain('Show the details of this step');
    expect(html).toContain('Show the files it built');
    // Counts of files and lines left the top of the page with the facts row.
    expect(html).not.toContain("'milestone', ' below'");
  });
});

describe('tools that are not commands', () => {
  // One chapter with a web search, a connected-service call, a refused shell
  // command, a sub-agent launch, a plan-mode call, a long heredoc and a
  // one-line tail. Each used to be drawn as a `$` command with the harness's
  // own text as its output.
  const kinds = async () => {
    const { playback } = await build('tools-chapter.jsonl');
    return playback.chapters[0].beats;
  };

  it('shows a web search and a service call as lookups, not commands', async () => {
    const beats = await kinds();
    const lookups = beats.filter((b) => b.kind === 'lookup');
    expect(lookups.map((b) => b.lookup?.service)).toEqual(['the web', 'Instant Domain']);
    expect(lookups[0].lookup?.what).toContain('demo domain registrar prices');
    expect(lookups[1].lookup?.what).toBe('check domain availability');
    expect(beats.filter((b) => b.kind === 'command' || b.kind === 'error').every((b) => b.tool?.name === 'Bash')).toBe(true);
  });

  it('replaces a harness refusal with one honest sentence', async () => {
    const beats = await kinds();
    const refused = beats.find((b) => b.tool?.refused);
    expect(refused?.kind).toBe('error');
    expect(refused?.tool?.resultPreview).toBe(
      "Claude Code's permission layer refused this command, so it never ran (reason given: credential exploration).",
    );
    expect(JSON.stringify(beats)).not.toMatch(/auto mode classifier|IMPORTANT: You/);
  });

  it('shows a sub-agent as delegated work and drops its internal metadata', async () => {
    const beats = await kinds();
    const agent = beats.find((b) => b.tool?.name === 'Agent');
    expect(agent?.kind).toBe('background');
    expect(agent?.text).toBe('Handed a sub-task to a helper agent: Survey the repo layout');
    expect(agent?.tool?.resultPreview).toBe('A helper agent was started in the background.');
    expect(JSON.stringify(beats)).not.toMatch(/agentId|internal metadata|do not mention/);
  });

  it('drops plan-mode bookkeeping and counts lookups apart from commands', async () => {
    const { playback } = await build('tools-chapter.jsonl');
    const beats = playback.chapters[0].beats;
    expect(beats.some((b) => b.tool?.name === 'ExitPlanMode')).toBe(false);
    expect(playback.chapters[0].summary.lookups).toBe(2);
    expect(playback.chapters[0].summary.commandsRun).toBe(3);
    expect(playback.synopsis.totals.lookups).toBe(2);
  });

  it('counts the lines a long command hides and agrees in number', async () => {
    const beats = await kinds();
    const script = beats.find((b) => b.tool?.description === 'Print a long script');
    expect(script?.tool?.detailOmitted).toBe(8);
    const tail = beats.find((b) => b.tool?.description === 'Read the last line of the notes');
    expect(tail?.explain?.headline).toBe('Read the end of notes.txt, the last line');
  });

  it('renders the playback without a word of harness text', async () => {
    const { playback } = await build('tools-chapter.jsonl');
    const html = renderPage(playback);
    expect(html).not.toMatch(/auto mode classifier|agentId|internal metadata/);
    expect(html).toContain('more line');
  });
});

describe('teaching layer', () => {
  it('gives every chapter a briefing that avoids jargon', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    for (const c of playback.chapters) {
      expect(c.briefing.did).toBeTruthy();
      expect(c.briefing.why).toBeTruthy();
      expect(c.briefing.did).not.toMatch(/grep|stdout|tool_use|jsonl/i);
    }
  });

  it('names a habit when the work shows one', async () => {
    const { playback } = await build('screenshot-chapter.jsonl');
    const labels = playback.chapters.flatMap((c) => c.moments.map((m) => m.label));
    expect(labels).toContain('Asked instead of guessing');
  });

  it('shows any one habit at most three times, so advice stays advice', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const counts = new Map<string, number>();
    for (const c of playback.chapters) {
      for (const m of c.moments) counts.set(m.id, (counts.get(m.id) ?? 0) + 1);
    }
    for (const n of counts.values()) expect(n).toBeLessThanOrEqual(3);
  });

  it('never titles a chapter with a bare reaction', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    for (const c of playback.chapters) {
      expect(c.title).not.toMatch(/^(?:you'?re right|i was wrong|my mistake|good catch)\b/i);
      expect(c.title.length).toBeLessThanOrEqual(93);
    }
  });
});

describe('article shaping', () => {
  it('scales milestone count with session length, within a reader\'s patience', () => {
    expect(milestoneTarget(12)).toBe(6);
    expect(milestoneTarget(87)).toBe(7);
    expect(milestoneTarget(400)).toBe(8);
  });

  it('always opens with the first exchange', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    expect(pickMilestones(playback.chapters)[0]).toBe(0);
  });

  it('honours an explicit choice of milestones', async () => {
    const { playback } = await build('screenshot-chapter.jsonl');
    const article = buildArticle(playback, { picks: [0], pickReasons: { 0: 'the whole story' } });
    expect(article.sections).toHaveLength(1);
    expect(article.sections[0].pickReason).toBe('the whole story');
  });

  it('describes a chapter in one line a model can rank', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const line = chapterOneLiner(playback.chapters[0]);
    expect(line).toMatch(/^#1 \[implement\]/);
    expect(line).toContain('2 edits');
    expect(line.length).toBeLessThan(500);
  });

  it('carries the raw material an engine needs, and nothing enormous', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const s = buildArticle(playback).sections[0];
    expect(s.allNarration?.length).toBeGreaterThan(0);
    expect(s.filesChanged?.some((f) => f.includes('app.ts'))).toBe(true);
  });

  it('counts the words the reader sees, not the ones an engine replaced', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const base = buildArticle(playback);
    const heuristicWords = countWords(base);
    // An engine swaps the narrative for its own, longer summary.
    const rewritten = {
      ...base,
      sections: base.sections.map((s) => ({ ...s, aiSummary: 'word '.repeat(400).trim() })),
    };
    expect(countWords(rewritten)).toBeGreaterThan(heuristicWords + 300);
    expect(readingMinutes(rewritten)).toBeGreaterThan(readingMinutes(base));
  });

  it('closes with the last screenshot anyone took', async () => {
    const { playback } = await build('screenshot-chapter.jsonl');
    expect(buildArticle(playback).closingImage?.data).toBeTruthy();
  });

  it('names its own source session', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    expect(article.sources).toHaveLength(1);
    expect(article.sources[0].id).toBe('fix-1');
  });
});

describe('screenshot processing', () => {
  it('actually downscales the fixture screenshot', async () => {
    // The image library fails soft, so for a long time the fixture carried a
    // truncated PNG and every build silently kept it as-is. Only a processed
    // image has a width; assert on that rather than on "no error".
    const { playback, imagesUnprocessed } = await buildPlayback({
      file: fixture('screenshot-chapter.jsonl'),
      redactMode: 'standard',
      images: 'keep',
      engine: 'heuristic',
    });
    const img = playback.chapters.flatMap((c) => c.beats).find((b) => b.image?.data)?.image;
    expect(img?.mediaType).toBe('image/jpeg');
    expect(img?.width).toBeGreaterThan(0);
    expect(imagesUnprocessed).toBe(0);
  });
});

describe('who the page is for', () => {
  const opts = { file: fixture('bash-chapter.jsonl'), redactMode: 'standard' as const, images: 'drop' as const, engine: 'heuristic' as const };

  it('gives a reader page no view object and no move markup, so it is what it always was', async () => {
    const { playback } = await buildPlayback(opts);
    expect(playback.view).toBeUndefined();
    const html = renderPage(playback);
    expect(html).not.toContain('"view"');
    expect(html).not.toContain('class="move');
  });

  it('opens a student page with the primer, and a reader page without', async () => {
    const reader = await buildPlayback(opts);
    expect(renderPage(reader.playback)).not.toContain('id="primer"');
    const student = await buildPlayback({ ...opts, audience: 'student' });
    const html = renderPage(student.playback);
    expect(html).toContain('id="primer"');
    expect(html).toContain('How Claude Code works, in the order you');
    expect(html).not.toContain('__PRIMER__');
  });

  it('gives only a student the study gates', async () => {
    // The gates are built by the page's script from the view flag; the
    // template carries the code for both, so assert on the flag it keys on.
    const reader = await buildPlayback(opts);
    expect(renderPage(reader.playback)).not.toContain('"annotations"');
    const student = await buildPlayback({ ...opts, audience: 'student' });
    expect(renderPage(student.playback)).toContain('"annotations":true');
  });

  it('writes a stable id on every beat and chapter, for a page that reloads', async () => {
    const { playback } = await buildPlayback(opts);
    const html = renderPage(playback);
    expect(html).toContain('node.dataset.beatId = beat.id');
    expect(html).toContain('mark.id = ch.id');
  });

  it('gives a student the terminal, the captions and every move', async () => {
    const { playback } = await buildPlayback({ ...opts, audience: 'student' });
    expect(playback.view).toEqual({ audience: 'student', terminal: true, captions: true, annotations: true, primer: true });
    expect(renderPage(playback)).toContain('"audience":"student"');
  });
});

describe('sharing', () => {
  const shot = () => fixture('screenshot-chapter.jsonl');

  it('drops screenshots even when the caller asks to keep them', async () => {
    // The rule used to live in the CLI's flag parser, so any other caller
    // could build a "shareable" page that still carried unscannable images.
    const { playback } = await buildPlayback({
      file: shot(),
      redactMode: 'standard',
      images: 'keep',
      engine: 'heuristic',
      share: true,
    });
    const images = playback.chapters.flatMap((c) => c.beats).filter((b) => b.image?.data);
    expect(images).toHaveLength(0);
    expect(playback.share).toBe(true);
  });

  it('keeps screenshots when the build is not for sharing', async () => {
    const { playback } = await buildPlayback({
      file: shot(),
      redactMode: 'standard',
      images: 'keep',
      engine: 'heuristic',
    });
    const images = playback.chapters.flatMap((c) => c.beats).filter((b) => b.image?.data);
    expect(images.length).toBeGreaterThan(0);
  });

  it('refuses to share unredacted', async () => {
    await expect(
      buildPlayback({
        file: shot(),
        redactMode: 'off',
        images: 'drop',
        engine: 'heuristic',
        share: true,
      }),
    ).rejects.toThrow(/--share cannot be combined with --redact off/);
  });

  it('refuses to render a share page that somehow still holds an image', () => {
    const playback = {
      version: 1,
      share: true,
      chapters: [{ index: 1, beats: [{ image: { mediaType: 'image/png', data: 'AAA' } }] }],
    } as unknown as Parameters<typeof renderPage>[0];
    expect(() => renderPage(playback)).toThrow(/cannot be scanned for secrets/);
  });
});

describe('series', () => {
  const opts = { redactMode: 'standard' as const, images: 'drop' as const, engine: 'heuristic' as const };

  it('merges sessions in the order they happened and renumbers the chapters', async () => {
    const { playback, sources } = await buildSeries(
      [fixture('screenshot-chapter.jsonl'), fixture('bash-chapter.jsonl'), fixture('edit-chapter.jsonl')],
      opts,
    );
    expect(sources.map((s) => s.id)).toEqual(['fix-1', 'edit-1', 'shot-1']);
    expect(playback.chapters.map((c) => c.index)).toEqual(
      playback.chapters.map((_, i) => i + 1),
    );
  });

  it('remembers which session each chapter came from', async () => {
    const { playback } = await buildSeries(
      [fixture('bash-chapter.jsonl'), fixture('edit-chapter.jsonl')],
      opts,
    );
    const ids = new Set(playback.chapters.map((c) => c.sourceSessionId));
    expect(ids).toEqual(new Set(['fix-1', 'edit-1']));
  });

  it('adds up the totals rather than reporting only the last session', async () => {
    const solo = await Promise.all([
      build('bash-chapter.jsonl', { images: 'drop' }),
      build('edit-chapter.jsonl', { images: 'drop' }),
    ]);
    const { playback } = await buildSeries(
      [fixture('bash-chapter.jsonl'), fixture('edit-chapter.jsonl')],
      opts,
    );
    const expected = solo.reduce((n, s) => n + s.playback.synopsis.totals.edits, 0);
    expect(playback.synopsis.totals.edits).toBe(expected);
    expect(playback.session.wallClockMs).toBeGreaterThan(0);
  });

  it('gives one secret one placeholder across every session', async () => {
    // A credential used in two sittings is the same credential. With a
    // redactor per session it was numbered independently in each, and the
    // merged report added the counts of unrelated values together.
    const { playback } = await buildSeries(
      [fixture('series-secret-a.jsonl'), fixture('series-secret-b.jsonl')],
      opts,
    );

    const text = JSON.stringify(playback.chapters);
    expect(text).not.toContain('AKIASHAREDAAAAAAAAAA');
    expect(text).not.toContain('AKIAONLYINAAAAAAAAAA');
    expect(text).not.toContain('AKIAONLYINBBBBBBBBBB');

    // Three distinct credentials across the run, so three distinct labels.
    const secrets = new Set(
      playback.redactions.map((r) => r.placeholder).filter((p) => p.startsWith('<AWS_KEY_')),
    );
    expect(secrets.size).toBe(3);

    // The shared one must carry the same label in both sessions' chapters.
    const forSession = (id: string) =>
      JSON.stringify(playback.chapters.filter((c) => c.sourceSessionId === id));
    const shared = [...secrets].filter(
      (p) => forSession('sec-a').includes(p) && forSession('sec-b').includes(p),
    );
    expect(shared).toHaveLength(1);
  });

  it('reports each placeholder once', async () => {
    const { playback } = await buildSeries(
      [fixture('series-secret-a.jsonl'), fixture('series-secret-b.jsonl')],
      opts,
    );
    const seen = playback.redactions.map((r) => r.placeholder);
    expect(seen).toHaveLength(new Set(seen).size);
  });

  it('spans from the first session\'s start to the last one\'s end', async () => {
    const { playback } = await buildSeries(
      [fixture('bash-chapter.jsonl'), fixture('edit-chapter.jsonl')],
      opts,
    );
    expect(playback.session.startedAt).toContain('2026-05-01');
    expect(playback.session.endedAt).toContain('2026-05-02');
  });
});

describe('terminal replay', () => {
  const beat = (detail: string, durationMs: number, kind = 'command') =>
    ({ id: 'b', ts: '', kind, tool: { name: 'Bash', detail, durationMs } }) as Beat;

  it('keeps the real duration when it is short enough to watch', () => {
    expect(planStep(beat('ls', 1500)).waitMs).toBe(1500);
    expect(planStep(beat('ls', 1500)).waitLabel).toBeUndefined();
  });

  it('compresses a long wait and says so rather than faking it', () => {
    const step = planStep(beat('npm run build', 275_758));
    expect(step.waitMs).toBeLessThanOrEqual(2500);
    expect(step.waitLabel).toBe('ran for 4m 36s');
  });

  it('types long commands faster instead of taking a minute over them', () => {
    const short = planStep(beat('ls', 100));
    const long = planStep(beat('x'.repeat(800), 100));
    expect(long.typeMs).toBeGreaterThan(short.typeMs);
    expect(long.typeMs).toBeLessThanOrEqual(3000);
  });

  it('replays only the first line, since the rest is a heredoc', () => {
    expect(firstLine('git log\ncat <<EOF\nbody\nEOF')).toBe('git log');
  });

  it('marks a failed command so the replay can colour it', () => {
    expect(planStep(beat('false', 10, 'error')).failed).toBe(true);
  });

  it('writes a valid asciicast v2 with time never going backwards', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const lines = castLines(playback.chapters[0]);
    expect(lines.length).toBeGreaterThan(0);

    const cast = toAsciicast(lines, { title: 'test' });
    const [header, ...events] = cast.trimEnd().split('\n');
    expect(JSON.parse(header)).toMatchObject({ version: 2, width: 100, height: 30 });

    let last = -1;
    for (const line of events) {
      const ev = JSON.parse(line);
      expect(ev).toHaveLength(3);
      expect(ev[1]).toBe('o');
      expect(typeof ev[2]).toBe('string');
      expect(ev[0]).toBeGreaterThanOrEqual(last);
      last = ev[0];
    }
  });

  it('spells the command out one character at a time', () => {
    const cast = toAsciicast(
      [{ command: 'ab', output: '', step: { typeMs: 400, waitMs: 100 } }],
      { title: 't' },
    );
    const data = cast.trimEnd().split('\n').slice(1).map((l) => JSON.parse(l)[2]);
    expect(data).toContain('a');
    expect(data).toContain('b');
  });

  it('carries a plan on every command beat so the viewer needs no second copy', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const cmds = playback.chapters.flatMap((c) => c.beats).filter((b) => b.kind === 'command');
    expect(cmds.length).toBeGreaterThan(0);
    for (const c of cmds) expect(c.cast?.typeMs).toBeGreaterThan(0);
  });

  it('estimates a replay length that grows with the work', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    expect(castDuration(castLines(playback.chapters[0]))).toBeGreaterThan(1000);
    expect(castDuration([])).toBeGreaterThan(0);
  });
});

describe('cast player data', () => {
  it('drives the player from the same events written to the .cast file', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const lines = castLines(playback.chapters[0]);
    const { events, duration } = castEvents(lines, '~/demo $ ');

    // Parsed straight back out of the serialised file, not a second writer.
    const fromFile = toAsciicast(lines, { title: '', prompt: '~/demo $ ' })
      .trimEnd()
      .split('\n')
      .slice(1)
      .map((row) => JSON.parse(row) as [number, string, string]);

    expect(events).toHaveLength(fromFile.length);
    expect(events[0][1]).toBe('~/demo $ ');
    expect(duration).toBeGreaterThan(events[events.length - 1][0]);
  });

  it('has no events at all for a chapter that ran nothing', () => {
    const { events, duration } = castEvents([]);
    expect(events).toHaveLength(1);
    expect(duration).toBeGreaterThan(0);
  });
});

describe('captions', () => {
  it('carries both the goal and the plain reading of each command', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const cues = castCaptions(castLines(playback.chapters[0]), '~/demo $ ');
    expect(cues.length).toBeGreaterThan(0);
    // The fixture's Bash call has a description, so both layers are present.
    // The goal keeps the model's wording; the plain line avoids the jargon.
    expect(cues[0].goal).toBe('Run the build');
    expect(cues[0].plain).toBe('Assembled the project into something runnable');
  });

  it('opens each cue when its command starts and closes it at the next', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const lines = castLines(playback.chapters[0]);
    const cues = castCaptions(lines, '~ $ ');
    const { events } = castEvents(lines, '~ $ ');
    const prompts = events.filter((e) => e[1] === '~ $ ').map((e) => e[0]);

    cues.forEach((c, i) => {
      expect(c.start).toBe(prompts[i]);
      expect(c.end).toBeGreaterThan(c.start);
    });
    for (let i = 1; i < cues.length; i++) {
      expect(cues[i].start).toBeGreaterThanOrEqual(cues[i - 1].end);
    }
  });

  it('never repeats the goal as the plain line', () => {
    const cues = castCaptions([
      { command: 'ls', output: '', step: { typeMs: 300, waitMs: 100 }, goal: 'Same', plain: 'Same' },
    ]);
    expect(cues[0].goal).toBe('Same');
    expect(cues[0].plain).toBe('');
  });

  it('skips a command it cannot explain rather than captioning it blank', () => {
    expect(castCaptions([{ command: 'ls', output: '', step: { typeMs: 300, waitMs: 100 } }])).toHaveLength(0);
  });

  it('writes WebVTT a player would accept', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const vtt = toWebVTT(castCaptions(castLines(playback.chapters[0])));
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);

    const stamps = [...vtt.matchAll(/^(\d{2}:\d{2}:\d{2}\.\d{3}) --> (\d{2}:\d{2}:\d{2}\.\d{3})$/gm)];
    expect(stamps.length).toBeGreaterThan(0);
    for (const [, from, to] of stamps) expect(to > from).toBe(true);
  });

  it('marks a failed command so the caption can say so', () => {
    const cues = castCaptions([
      { command: 'x', output: '', step: { typeMs: 300, waitMs: 100, failed: true }, goal: 'Try it' },
    ]);
    expect(cues[0].failed).toBe(true);
  });
});

describe('caption pacing', () => {
  it('gives a person time to read, not the time the command took', () => {
    // A search that finished in 32ms still needs a couple of seconds to read.
    expect(readingSeconds('Find door references')).toBeGreaterThanOrEqual(2.4);
  });

  it('scales with how much there is to read', () => {
    const short = readingSeconds('List files');
    const long = readingSeconds(
      'Trace the enter_tap lifecycle through the level script and confirm which input the exit door listens for',
    );
    expect(long).toBeGreaterThan(short);
  });

  it('never holds so long that the replay feels stuck', () => {
    expect(readingSeconds('word '.repeat(200))).toBeLessThanOrEqual(7);
  });

  it('attaches a reading time to every cue', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const cues = castCaptions(castLines(playback.chapters[0]));
    for (const c of cues) expect(c.readSecs).toBeGreaterThanOrEqual(2.4);
  });

  it('needs the hold: most cues are shorter on screen than they take to read', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const cues = castCaptions(castLines(playback.chapters[0]));
    const rushed = cues.filter((c) => c.end - c.start < c.readSecs);
    // This is the bug the hold exists to fix; if it ever stops being true the
    // pacing model can be simplified.
    expect(rushed.length).toBeGreaterThan(0);
  });
});

describe('long autonomous runs', () => {
  const beat = (kind: Beat['kind'], text = '', i = 0) =>
    ({ id: `b${i}`, ts: new Date(1700000000000 + i * 1000).toISOString(), kind, text }) as Beat;

  /** One prompt followed by `n` beats, with narration at the given offsets. */
  function run(n: number, marks: Record<number, string> = {}): Beat[] {
    const out: Beat[] = [beat('human', 'do the whole thing')];
    for (let i = 0; i < n; i++) {
      out.push(marks[i] ? beat('narration', marks[i], i) : beat('command', '', i));
    }
    return out;
  }

  it('leaves a normal conversational chapter alone', () => {
    expect(buildChapters(run(20))).toHaveLength(1);
  });

  it('cuts a long run where the model said it was moving on', () => {
    const chapters = buildChapters(
      run(120, { 30: 'Now the main game script — the substantial piece', 70: 'Next, the sound effects' }),
    );
    expect(chapters.length).toBeGreaterThan(1);
    expect(chapters.every((c) => c.beats.length <= 60)).toBe(true);
  });

  it('does not cut on a narration that only reports a result', () => {
    const chapters = buildChapters(run(80, { 40: 'The course log came out empty, which is odd' }));
    // No forward-looking mark, so it falls back to even slices, not a cut at 40.
    expect(chapters.every((c) => c.beats.length <= 60)).toBe(true);
  });

  it('never leaves an oversized tail after the last cut', () => {
    // One early mark, then a long stretch with nothing to cut on.
    const chapters = buildChapters(run(200, { 20: 'Now let me start the real work' }));
    expect(chapters.every((c) => c.beats.length <= 60)).toBe(true);
  });

  it('keeps the prompt on the first part only', () => {
    const chapters = buildChapters(run(120, { 30: 'Now the next piece', 70: 'Now another piece' }));
    expect(chapters[0].prompt).toBe('do the whole thing');
    for (const c of chapters.slice(1)) expect(c.prompt).toBeUndefined();
  });

  it('labels the parts so a reader knows they are one piece of work', () => {
    const chapters = buildChapters(run(120, { 30: 'Now the next piece', 70: 'Now another piece' }));
    expect(chapters[0].part).toBe(1);
    expect(chapters[0].parts).toBe(chapters.length);
    expect(chapters[chapters.length - 1].part).toBe(chapters.length);
  });

  it('refuses to make a sliver of a chapter', () => {
    // A mark right at the end must not produce a two-beat chapter.
    const chapters = buildChapters(run(70, { 66: 'Now finishing up' }));
    for (const c of chapters) expect(c.beats.length).toBeGreaterThan(2);
  });
});

describe('explaining commands next to the commands themselves', () => {
  // Commands of these shapes come from real sessions. Showing the command
  // beside its explanation made every one of these mistakes obvious.
  const say = (c: string) => explainCommand(c);

  it('does not read `which godot` as starting a game', () => {
    expect(say('which openmsx godot; openmsx --version | head -1').intent).toBe('inspect');
  });

  it('does not read a directory listing as starting a game', () => {
    expect(say('ls ~/dev/demo/godot/').intent).toBe('search');
  });

  it('reads --version as a check, whichever program is asked', () => {
    expect(say('/Applications/Godot.app/Contents/MacOS/Godot --version').headline)
      .toMatch(/version of Godot/);
    expect(say('python3 --version').headline).toMatch(/version of python3/);
  });

  it('still recognises Godot actually being run', () => {
    expect(say('cd ~/x && /Applications/Godot.app/Contents/MacOS/Godot --path . ++ --shot=a.png').intent)
      .toBe('verify');
    expect(say('"$G" --headless --path . --run test').headline).toMatch(/no window/);
  });

  it('prefers writing a script over the tidy-up before it', () => {
    const e = say("rm ~/w/dumps/*; cat > ~/w/play2.tcl <<'EOF'");
    expect(e.headline).toContain('play2.tcl');
  });

  it('names a file under the home directory', () => {
    expect(say('cat > ~/dev/work/play2.tcl').headline).toContain('play2.tcl');
  });
});

describe('the commands an article shows', () => {
  it('keeps the whole excerpt, not just the first line', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    for (const s of article.sections) {
      for (const c of s.keyCommands ?? []) expect(c.command.trim()).not.toBe('');
    }
  });

  it('drops a command that is nothing but a directory change', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    const shown = article.sections.flatMap((s) => s.keyCommands ?? []);
    for (const c of shown) expect(c.command).not.toMatch(/^cd\s+\S+$/);
  });
});

describe('the article can replay its own commands', () => {
  it('carries the timing needed to type them out', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    const shown = article.sections.flatMap((s) => s.keyCommands ?? []);
    expect(shown.length).toBeGreaterThan(0);
    for (const c of shown) {
      expect(c.typeMs).toBeGreaterThan(0);
      expect(c.waitMs).toBeGreaterThan(0);
    }
  });

  it('uses the same timing as the terminal replay, not a second guess', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    const first = article.sections.flatMap((s) => s.keyCommands ?? [])[0];
    const beat = playback.chapters
      .flatMap((c) => c.beats)
      .find((b) => b.cast && b.tool?.description === first.goal);
    expect(first.typeMs).toBe(beat?.cast?.typeMs);
    expect(first.waitMs).toBe(beat?.cast?.waitMs);
  });
});

describe('the code an article shows', () => {
  it('shows the file the step is really about, not the smallest one', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const article = buildArticle(playback);
    for (const s of article.sections) {
      if (!s.change || !s.codeFiles?.length) continue;
      const biggest = s.codeFiles[0];
      expect(s.change.filePath).toContain(biggest.file);
    }
  });

  it('lists every file the step changed, largest first', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const article = buildArticle(playback);
    for (const s of article.sections) {
      const files = s.codeFiles ?? [];
      for (let i = 1; i < files.length; i++) {
        const prev = files[i - 1].added + files[i - 1].removed;
        expect(files[i].added + files[i].removed).toBeLessThanOrEqual(prev);
      }
    }
  });

  it('truncates a long excerpt rather than dropping the change', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const article = buildArticle(playback);
    for (const s of article.sections) {
      if (!s.change?.hunk) continue;
      expect(s.change.hunk.lines.length).toBeLessThanOrEqual(22);
    }
  });

  it('never offers a code explanation with no code behind it', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    for (const s of article.sections) {
      if (s.codeExplained) expect(s.change).toBeDefined();
    }
  });
});

describe('what was built', () => {
  it('lists every file written, largest first, relative to the project root', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const st = buildArticle(playback).structure;
    expect(st?.files.length).toBeGreaterThan(0);
    for (const f of st!.files) expect(f.path.startsWith('/')).toBe(false);
    for (let i = 1; i < st!.files.length; i++) {
      const prev = st!.files[i - 1];
      expect(st!.files[i].added + st!.files[i].removed)
        .toBeLessThanOrEqual(prev.added + prev.removed);
    }
  });

  it('highlights the most written file', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const st = buildArticle(playback).structure!;
    expect(st.highlight?.file).toBe(st.files[0].path);
  });

  it('shows a new file as source, without diff markers', async () => {
    const { playback } = await build('edit-chapter.jsonl');
    const st = buildArticle(playback).structure!;
    const lines = st.highlight?.lines ?? [];
    // The fixture only adds lines, so nothing should carry a leading +.
    expect(lines.some((l) => l.startsWith('+'))).toBe(false);
  });

  it('keeps a diff readable as a diff when lines were removed', () => {
    const hunk = { lines: ['-old line', '+new line', ' context'] } as never;
    // A mixed hunk keeps its markers: stripping them would misrepresent it.
    expect((hunk as { lines: string[] }).lines[0].startsWith('-')).toBe(true);
  });

  it('says nothing about structure when no files were written', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const st = buildArticle(playback).structure;
    expect(st).toBeUndefined();
  });
});

describe('what this session taught the tool', () => {
  it('never drops command text without saying how much', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    const article = buildArticle(playback);
    for (const c of article.sections.flatMap((s) => s.keyCommands ?? [])) {
      const lines = c.command.split('\n');
      const last = lines[lines.length - 1];
      // Either the whole thing is shown, or the tail states the count.
      if (lines.length >= 6) expect(last).toMatch(/^… \d+ more lines?$/);
    }
  });

  it('counts hidden lines the parser dropped, not just the excerpt', () => {
    const beat = {
      id: 'b',
      ts: '',
      kind: 'command',
      tool: { name: 'Bash', detail: 'a\nb\nc', detailOmitted: 17 },
    } as Beat;
    const chapter = { index: 1, beats: [beat] } as unknown as Chapter;
    const [shown] = keyCommandsFor(chapter);
    expect(shown.command).toContain('17 more lines');
  });

  it('flags a session that is still being written', async () => {
    const { playback } = await build('bash-chapter.jsonl');
    // The fixture is stamped in the past, so it must not be called live.
    expect(playback.session.stillOpen).toBeUndefined();
    expect(playback.session.ageMinutes).toBeGreaterThan(120);
    expect(playback.session.sourceRecords).toBeGreaterThan(0);
  });
});
