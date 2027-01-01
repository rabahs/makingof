import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { addNote, initProject, projectRoot, readNotes, readProjectConfig, RECORD_START, setProjectKeep } from '../core/src/record.ts';

const fresh = () => mkdtempSync(join(tmpdir(), 'makingof-record-'));

describe('record from day one', () => {
  it('writes the instructions into the files the agents read, once', () => {
    const root = fresh();
    writeFileSync(join(root, 'CLAUDE.md'), '# Project\n\nRules.\n');
    writeFileSync(join(root, 'AGENTS.md'), '# Agents\n');
    const first = initProject(root, 'clips');
    expect(first.wrote.sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    const claude = readFileSync(join(root, 'CLAUDE.md'), 'utf8');
    expect(claude.startsWith('# Project\n\nRules.\n')).toBe(true);
    expect(claude).toContain('clip of at most 20 seconds');

    const second = initProject(root, 'clips');
    expect(second.wrote).toEqual([]);
    expect(second.alreadyPresent.sort()).toEqual(['AGENTS.md', 'CLAUDE.md']);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8').split(RECORD_START)).toHaveLength(2);
  });

  it('gives a project with neither file an AGENTS.md and a CLAUDE.md that imports it', () => {
    const root = fresh();
    const r = initProject(root, 'stills');
    expect(r.created).toEqual(expect.arrayContaining(['AGENTS.md', 'CLAUDE.md']));
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
    expect(readFileSync(join(root, 'AGENTS.md'), 'utf8')).not.toContain('clip of at most');
    // The import is enough: running again adds nothing to CLAUDE.md.
    expect(initProject(root, 'stills').wrote).toEqual([]);
    expect(readFileSync(join(root, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
  });

  it('remembers to keep a project without deciding its record, and init keeps that choice', () => {
    const root = fresh();
    setProjectKeep(root, true);
    expect(readProjectConfig(root)).toMatchObject({ keep: true });
    expect(readProjectConfig(root)?.record).toBeUndefined();
    // Saying no to a record does not undo keeping the sessions.
    initProject(root, 'off');
    expect(readProjectConfig(root)).toMatchObject({ record: 'off', keep: true });
    setProjectKeep(root, false);
    expect(readProjectConfig(root)).toMatchObject({ record: 'off', keep: false });
    // A record means its sessions are kept.
    initProject(root, 'stills');
    expect(readProjectConfig(root)).toMatchObject({ record: 'stills', keep: true });
  });

  it('keeps the media out of git and the notes in', () => {
    const root = fresh();
    writeFileSync(join(root, '.gitignore'), 'node_modules/');
    initProject(root, 'stills');
    const gi = readFileSync(join(root, '.gitignore'), 'utf8');
    expect(gi).toContain('node_modules/\n');
    expect(gi).toContain('\nmakingof/media/\n');
    initProject(root, 'stills');
    expect(readFileSync(join(root, '.gitignore'), 'utf8').match(/makingof\/media\//g)).toHaveLength(1);
  });

  it('records an answer of off without writing any instructions', () => {
    const root = fresh();
    initProject(root, 'off');
    expect(readProjectConfig(root)?.record).toBe('off');
    expect(existsSync(join(root, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(root, 'makingof'))).toBe(false);
  });

  it('notes an iteration in the log and the index, and refuses media that is not there', () => {
    const root = fresh();
    initProject(root, 'stills');
    mkdirSync(join(root, 'makingof', 'media'), { recursive: true });
    writeFileSync(join(root, 'makingof', 'media', '2026-11-26_v3_door.png'), 'png');
    addNote(root, { kind: 'iteration', version: '3', what: 'Door moved | 5 m south', why: 'The plan puts it there', media: ['makingof/media/2026-11-26_v3_door.png'] }, new Date('2026-11-26T10:00:00Z'));
    expect(() => addNote(root, { kind: 'note', what: 'x', media: ['makingof/media/missing.png'] })).toThrow(/No file at/);
    expect(() => addNote(root, { kind: 'note', what: '  ' })).toThrow(/--what/);
    const notes = readNotes(root);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'iteration', version: '3', what: 'Door moved | 5 m south' });
    const index = readFileSync(join(root, 'makingof', 'index.md'), 'utf8');
    expect(index).toContain('| 2026-11-26 10:00 | iteration | 3 | Door moved \\| 5 m south | The plan puts it there | [2026-11-26_v3_door.png](media/2026-11-26_v3_door.png) |');
  });

  it('finds the project from a folder inside it', () => {
    const root = fresh();
    initProject(root, 'stills');
    mkdirSync(join(root, 'src', 'deep'), { recursive: true });
    expect(projectRoot(join(root, 'src', 'deep'))).toBe(root);
  });
});
