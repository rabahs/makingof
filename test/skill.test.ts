import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// SKILL.md is what a stranger's agent follows with nothing else to go on, so
// what it says to run has to exist.
const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('SKILL.md', () => {
  const skill = read('SKILL.md');

  it('is the same file the Claude Code plugin ships', () => {
    expect(read('plugin/skills/makingof/SKILL.md')).toBe(skill);
  });

  it('names and describes itself within what a skill loader accepts', () => {
    const front = /^---\nname: (\S+)\ndescription: (.+)\n---\n/.exec(skill);
    expect(front?.[1]).toBe('makingof');
    expect(front?.[2].length).toBeLessThanOrEqual(1024);
  });

  it('only tells an agent to run commands that the tool has', () => {
    const usage = execFileSync(process.execPath, [join(root, 'node_modules/tsx/dist/cli.mjs'), join(root, 'core/src/cli.ts'), '--help'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const commands = [...skill.matchAll(/`makingof ([a-z-]+)/g)].map((m) => m[1]).concat([...skill.matchAll(/^\s*makingof ([a-z-]+)/gm)].map((m) => m[1]));
    expect(commands.length).toBeGreaterThan(8);
    for (const c of new Set(commands)) expect(usage, c).toMatch(new RegExp(`\\b${c}\\b`));
  });
});
