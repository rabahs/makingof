import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { promptsFor } from '../core/src/story/claude-code.ts';
import { MODE_IDS, modeForAudience, parseMode, profileFor, viewFor } from '../core/src/modes.ts';
import { chapterDigest } from '../core/src/teach.ts';

const golden = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'prompts.v9.json'), 'utf8')) as Record<
  string,
  { system: string; schemas: Record<string, string> }
>;

describe('modes', () => {
  // The cache key hashes the system prompt and the schema. A one-byte drift in
  // either re-bills every cached call and can change accepted pages, so the
  // prompts from before modes are held here and must come out unchanged.
  // The overview is held to the prompts from before modes; learn, which got
  // its own wording on 26 Nov 2026, to the copy taken then.
  const learnGolden = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'prompts.learn.json'), 'utf8')) as typeof golden;
  for (const [mode, held] of [['overview', golden.overview], ['learn', learnGolden.learn]] as const) {
    it(`sends the ${mode} prompts byte for byte as held`, () => {
      const now = promptsFor(mode);
      expect(now.system).toBe(held.system);
      for (const [kind, schema] of Object.entries(held.schemas)) {
        expect(JSON.stringify(now.schemas[kind]), kind).toBe(schema);
      }
      expect(Object.keys(now.schemas).sort()).toEqual(Object.keys(held.schemas).sort());
    });
  }

  it('gives learn the teaching fields and leaves the overview without them', () => {
    const learn = promptsFor('learn').schemas as Record<string, { properties: Record<string, unknown> }>;
    const overview = promptsFor('overview').schemas as Record<string, { properties: Record<string, unknown> }>;
    expect(Object.keys(learn.section.properties)).toEqual(expect.arrayContaining(['technique', 'predict_question', 'try_it']));
    expect(Object.keys(learn.approach.properties)).toContain('decomposition');
    expect(Object.keys(overview.section.properties)).not.toContain('try_it');
    expect(promptsFor('learn').system).toContain('first-year engineering student');
  });

  it('maps the older --for values onto modes', () => {
    expect(modeForAudience('reader')).toBe('overview');
    expect(modeForAudience('student')).toBe('learn');
    expect(profileFor(undefined, 'student').id).toBe('learn');
    expect(profileFor('overview', 'student').id).toBe('overview');
    expect(profileFor().id).toBe('overview');
  });

  it('refuses a mode that does not exist, naming the ones that do', () => {
    expect(parseMode('learn')).toBe('learn');
    expect(() => parseMode('story')).toThrow(/its own command.*makingof story/);
    expect(() => parseMode('poem')).toThrow(/Use one of: overview, learn, deep/);
    expect(MODE_IDS).toEqual(['overview', 'learn', 'deep']);
  });

  it('gives the overview no playback view and learn the student one', () => {
    expect(viewFor(profileFor('overview'))).toBeUndefined();
    // Served pages carry this object; its keys and order are what they were.
    expect(JSON.stringify(viewFor(profileFor('learn')))).toBe(
      '{"audience":"student","terminal":true,"captions":true,"annotations":true,"primer":true}',
    );
  });

  it('builds the same chapter digest from a mode as from the older voice', () => {
    const chapter = {
      index: 3,
      phase: 'build',
      prompt: 'fix the cart pit',
      summary: { edits: 2, commandsRun: 1, lookups: 0, screenshots: 0, errors: 1 },
      beats: [
        { kind: 'command', tool: { description: 'Run the recipes' }, move: { kind: 'verify', from: 'edit' } },
      ],
      recoveries: [{ failure: 'test failed', what: 'reran', outcome: 'passed' }],
      outcome: 'All 16 recipes pass.',
    } as never;
    expect(chapterDigest(chapter, profileFor('learn').digest)).toBe(chapterDigest(chapter, 'student'));
    expect(chapterDigest(chapter, profileFor('overview').digest)).toBe(chapterDigest(chapter, 'reader'));
    expect(chapterDigest(chapter, 'student')).toContain('moves: verify←edit');
    expect(chapterDigest(chapter, 'reader')).not.toContain('moves:');
  });
});
