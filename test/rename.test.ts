import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { libraryHome } from '../core/src/library.ts';

// aiexplainer became makingof on 26 Nov 2026. Someone who already has a
// library must keep it: their archived transcripts may be the only copy left
// after Claude Code's thirty-day cleanup.
describe('the library folder after the rename', () => {
  const saved = { HOME: process.env.HOME, M: process.env.MAKINGOF_HOME, A: process.env.AIEXPLAINER_HOME };
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'makingof-rename-'));
    process.env.HOME = home;
    delete process.env.MAKINGOF_HOME;
    delete process.env.AIEXPLAINER_HOME;
  });

  afterEach(() => {
    process.env.HOME = saved.HOME;
    if (saved.M === undefined) delete process.env.MAKINGOF_HOME; else process.env.MAKINGOF_HOME = saved.M;
    if (saved.A === undefined) delete process.env.AIEXPLAINER_HOME; else process.env.AIEXPLAINER_HOME = saved.A;
  });

  it('uses ~/.makingof for someone new', () => {
    expect(libraryHome()).toBe(join(home, '.makingof'));
  });

  it('keeps using ~/.aiexplainer when that is the library that exists', () => {
    mkdirSync(join(home, '.aiexplainer'));
    expect(libraryHome()).toBe(join(home, '.aiexplainer'));
  });

  it('prefers ~/.makingof once it exists', () => {
    mkdirSync(join(home, '.aiexplainer'));
    mkdirSync(join(home, '.makingof'));
    expect(libraryHome()).toBe(join(home, '.makingof'));
  });

  it('honours either environment variable, the new name first', () => {
    process.env.AIEXPLAINER_HOME = '/old';
    expect(libraryHome()).toBe('/old');
    process.env.MAKINGOF_HOME = '/new';
    expect(libraryHome()).toBe('/new');
  });
});
