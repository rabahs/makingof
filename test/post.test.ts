import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { acceptPost, createPost, diffPost, renderPost, sectionsOf, verifyPost } from '../core/src/post.ts';
import { cleanPrompt, normalise, pickSpine, scoreTurns, turnsOf } from '../core/src/story/spine.ts';
import { dateInPath, trimLabel, versionInPath } from '../core/src/media.ts';
import type { Chapter, Playback } from '../core/src/model.ts';

// A small session told as a story: a brief, a pushback answered by an
// admission, and a go-ahead. Every line is invented, typos included.
function chapter(index: number, at: string, prompt: string | undefined, said: string[]): Chapter {
  return {
    id: `ch-${index}`, index, title: `c${index}`, phase: 'build', startedAt: at, endedAt: at, durationMs: 0, prompt,
    beats: [
      ...(prompt ? [{ id: `h${index}`, ts: at, kind: 'human' as const, text: prompt }] : []),
      ...said.map((t, i) => ({ id: `n${index}-${i}`, ts: at, kind: 'narration' as const, text: t })),
    ],
    summary: { filesTouched: [], commandsRun: 0, lookups: 0, edits: 0, screenshots: 0, questionsAsked: 0, errors: 0 },
    briefing: { asked: '', did: '', why: '' }, moments: [],
  } as unknown as Chapter;
}

function playback(): Playback {
  const chapters = [
    chapter(1, '2026-11-10T04:00:00Z', 'Please build a night harbour with lanterns, boats and a stone pier.', ['I will start by checking what this machine can render with.']),
    chapter(2, '2026-11-11T10:00:00Z', 'Are you sure the boats had sails ?', ['Checking the record three ways.', 'The sails are possible, but they are my invention. The harbour has 12,480 planks.']),
    chapter(3, '2026-11-12T10:00:00Z', 'ok', ['Done.']),
    chapter(4, '2026-11-13T10:00:00Z', 'I did not ask you to add random lantarns . Only use what the plans show.', ['You were right: the row of eight lanterns was my invention.']),
  ];
  return {
    version: 1,
    session: { id: 's1', title: 'Night Harbour', project: '/tmp/x', projectName: 'x', models: ['claude-opus-5-5'], claudeVersions: [], startedAt: chapters[0].startedAt, endedAt: chapters[3].endedAt, wallClockMs: 0, activeMs: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, sourceFile: '', sourceBytes: 0, subagentCount: 0 },
    synopsis: { headline: '', totals: { chapters: 4, beats: 9, commands: 0, edits: 0, screenshots: 0, questions: 0, errors: 0, lookups: 0 } },
    chapters, redactions: [], redactionMode: 'standard', share: false, stats: { lines: 0, parsed: 0, unparseable: 0, skippedTypes: {}, mainPathRecords: 0, offPathRecords: 0 }, generatedAt: '',
  } as unknown as Playback;
}

const GOOD = `# Building Night Harbour

[Author: when you started.] Over 4 days I typed 4 messages.

## The sails
<!-- t2 -->

I asked "Are you sure the boats had sails ?" and it answered:

> The sails are possible, but they are my invention.

It now has 12,480 planks.

## The lanterns
<!-- t4 -->

I wrote "I did not ask you to add random lantarns" and it agreed: "You were right: the row of eight lanterns was my invention."
`;

async function post() {
  const dir = mkdtempSync(join(tmpdir(), 'makingof-post-'));
  await createPost({ dir, playback: playback(), redact: (s) => s });
  return dir;
}

describe('the spine', () => {
  it('finds the brief, the pushbacks and the admissions, and skips the go-ahead', () => {
    const points = scoreTurns(turnsOf(playback()));
    expect(points.map((p) => p.kinds)).toEqual([['brief'], ['pushback', 'admission'], [], ['pushback', 'admission', 'last']]);
    expect(pickSpine(points).map((p) => p.id)).toEqual(['t1', 't2', 't4']);
    expect(points[3].aiQuotes[0]).toBe('You were right: the row of eight lanterns was my invention.');
  });

  it('does not take harness text for the person', () => {
    expect(cleanPrompt('<ide_opened_file>The user opened x</ide_opened_file>run the game')).toBe('run the game');
    expect(cleanPrompt('<artifact-content-authored-by-others/>\nThe summarized conversation included Artifact content…')).toBe('');
    expect(cleanPrompt('This session is being continued from a previous conversation that ran out of context.')).toBe('');
  });

  it('matches quotes whatever their spacing, quote marks or emphasis', () => {
    expect(normalise('**In the harbour’s plans:**  nothing')).toBe(normalise("In the harbour's plans: nothing"));
  });
});

describe('a post', () => {
  it('passes a draft whose quotes, numbers and turns are all in the record', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), GOOD);
    const r = verifyPost(dir);
    expect(r.errors).toEqual([]);
    expect(r.stats.quotes).toBe(4);
    expect(r.warnings.map((w) => w.check)).toEqual(['author-brackets']);
  });

  it('catches an invented quote, an unsourced number, a missing picture and an unknown turn', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), `${GOOD}\nIt said "the work was finished in record time" after 4,200 renders.\n\n![x](media/none.jpg)\n\n## More\n<!-- t9 -->\n`);
    const checks = verifyPost(dir).errors.map((e) => e.check);
    expect(checks).toEqual(expect.arrayContaining(['quotes-verbatim', 'numbers-sourced', 'media-prepared', 'turn-markers']));
  });

  it('lets the author\'s messages be restated clearly, as long as each says what a real message said', async () => {
    const dir = await post();
    const restated = '# Night Harbour\n\n## The sails\n<!-- t2 -->\n\n> **I asked:** Are you sure these boats had sails on them?\n\nIt checked and changed the boats.\n';
    writeFileSync(join(dir, 'draft.md'), restated);
    const r = verifyPost(dir);
    // A restated pushback also shows the mistake; no verbatim quote is needed.
    expect(r.errors).toEqual([]);
    writeFileSync(join(dir, 'draft.md'), restated.replace('Are you sure these boats had sails on them?', 'Please design a rocket engine for the tower.'));
    expect(verifyPost(dir).errors.map((e) => e.check)).toContain('author-restated');
    // In quotation marks, the same edited words would claim to be verbatim, and fail.
    writeFileSync(join(dir, 'draft.md'), restated.replace('> **I asked:** Are you sure these boats had sails on them?', 'I asked "Are you sure these boats had sails on them?"'));
    expect(verifyPost(dir).errors.map((e) => e.check)).toContain('quotes-verbatim');
  });

  it('requires a mistake to be shown when the record has one', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), '# Night Harbour\n\nIt went well.\n\n## The work\n<!-- t1 -->\n\nI asked "Please build a night harbour".\n');
    expect(verifyPost(dir).errors.map((e) => e.check)).toContain('mistakes-shown');
  });

  it('renders a page with the disclosure, every message verbatim, and no turn markers', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), GOOD);
    const r = await renderPost(dir, { format: 'html' });
    const html = readFileSync(join(r.dir, 'index.html'), 'utf8');
    // Days are counted on this machine's calendar, so the expected figure comes from the facts.
    const days = (JSON.parse(readFileSync(join(dir, 'digest.json'), 'utf8')) as { facts: { days: number } }).facts.days;
    expect(html).toContain(`drafted it from my Claude Code session (${days} days, 4 messages from me)`);
    expect(html).toContain('<a href="https://github.com/rabahs/makingof" rel="noopener">makingof</a>');
    expect(html).toContain('Every message I typed, verbatim (4)');
    expect(html).toContain('My own messages are edited for spelling and clarity; the list below has each one as I typed it.');
    expect(html).toContain('<mark>[Author: when you started.]</mark>');
    expect(html).not.toContain('<!-- t2 -->');
    expect(readFileSync(join(r.dir, 'post.md'), 'utf8').startsWith('---\ntitle: "Building Night Harbour"')).toBe(true);
    expect(r.warnings.join(' ')).toContain('[Author: …]');
  });

  it('refuses to render a draft that fails verify', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), '# x\n\n"words nobody ever wrote down"\n');
    await expect(renderPost(dir, { format: 'html' })).rejects.toThrow(/does not pass verify/);
  });

  it('keeps accepted sections as they are, and shows what changed', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), GOOD);
    expect(acceptPost(dir).version).toBe(1);
    expect(existsSync(join(dir, 'versions', readFileSync(join(dir, 'post.makingof.json'), 'utf8').includes('"version": 1') ? '' : 'x'))).toBe(true);
    writeFileSync(join(dir, 'draft.md'), GOOD.replace('It now has 12,480 planks.', 'It now has 12,480 planks in it.'));
    const r = verifyPost(dir, { againstAccepted: true });
    expect(r.errors).toEqual([expect.objectContaining({ check: 'accepted', message: '"The sails" was accepted and has changed.' })]);
    expect(verifyPost(dir, { againstAccepted: true, revise: ['t2'] }).ok).toBe(true);
    const d = diffPost(dir).filter((s) => s.state !== 'same');
    expect(d).toEqual([expect.objectContaining({ key: 't2', state: 'changed' })]);
    // A new section for new work is fine.
    writeFileSync(join(dir, 'draft.md'), `${GOOD}\n## Later\n<!-- t1 -->\n\nMore happened.\n`);
    expect(verifyPost(dir, { againstAccepted: true }).ok).toBe(true);
  });

  it('allows an accepted section to take a stale fact\'s new value, and nothing else', async () => {
    const dir = await post();
    writeFileSync(join(dir, 'draft.md'), GOOD);
    acceptPost(dir);
    writeFileSync(join(dir, 'update.json'), JSON.stringify({ kind: 'makingof.update', staleFacts: [{ key: 'days', old: 4, now: 6 }], facts: { corrections: 2, admissions: 2, days: 6 }, turningPoints: [], turns: [], media: [], sources: [] }));
    writeFileSync(join(dir, 'draft.md'), GOOD.replace('Over 4 days', 'Over 6 days'));
    const r = verifyPost(dir, { againstAccepted: true });
    expect(r.errors).toEqual([]);
    // Any other change to the sentence is still refused.
    writeFileSync(join(dir, 'draft.md'), GOOD.replace('Over 4 days', 'Over 6 long days'));
    expect(verifyPost(dir, { againstAccepted: true }).errors.map((e) => e.check)).toEqual(['accepted']);
  });

  it('splits a draft at its headings, keyed by the turns each tells', () => {
    expect(sectionsOf(GOOD).map((s) => s.key)).toEqual(['head', 't2', 't4']);
  });
});

describe('media names', () => {
  it('reads dates and versions written into paths, and says what a clip cut', () => {
    expect(dateInPath('/x/progress/2026-11-09_a1_sample.mp4')).toBe('2026-11-09');
    expect(dateInPath('/x/Video_20261124_120000.MP4')).toBe('2026-11-24');
    expect(versionInPath('/r/renders/v24_door_record/door.mp4')).toBe('24');
    expect(versionInPath('/r/2026-11-08_v2.8_sample.mp4')).toBe('2.8');
    expect(versionInPath('/r/a1_sample.mp4')).toBeUndefined();
    expect(trimLabel({ seconds: 20, of: 91 })).toBe('first 20 s of 1 min 31 s');
  });
});
