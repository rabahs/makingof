import { describe, expect, it } from 'vitest';
import type { Beat, Chapter, MoveKind } from '../core/src/model.ts';
import { explainCommand } from '../core/src/explain.ts';
import { annotateMoves, findRecoveries, moveText, RULES, thinMoves } from '../core/src/moves.ts';
import { buildChapters } from '../core/src/story/heuristic.ts';
import { chapterDigest } from '../core/src/teach.ts';

// ---- a small factory for hand-built sequences -------------------------------

let seq = 0;
const stamp = () => new Date(Date.UTC(2026, 5, 1, 9, 0, seq)).toISOString();

function cmd(description: string, detail: string, result = 'ok', failed = false): Beat {
  seq++;
  return {
    id: `cmd-${seq}`,
    ts: stamp(),
    kind: failed ? 'error' : 'command',
    tool: { name: 'Bash', description, detail, resultPreview: result, isError: failed || undefined },
    explain: explainCommand(detail, description),
  };
}
const read = (files: string[]): Beat => {
  seq++;
  return { id: `read-${seq}`, ts: stamp(), kind: 'read', tool: { name: 'Read' }, files };
};
const grep = (): Beat => {
  seq++;
  return { id: `read-${seq}`, ts: stamp(), kind: 'read', tool: { name: 'Grep', resultPreview: 'a.gd:12: door' } };
};
const edit = (filePath: string): Beat => {
  seq++;
  return { id: `edit-${seq}`, ts: stamp(), kind: 'edit', edit: { filePath, hunks: [], added: 1, removed: 1 } };
};
const write = (filePath: string): Beat => {
  seq++;
  return { id: `edit-${seq}`, ts: stamp(), kind: 'write', edit: { filePath, hunks: [], added: 5, removed: 0, created: true } };
};
const say = (text: string): Beat => {
  seq++;
  return { id: `say-${seq}`, ts: stamp(), kind: 'narration', text };
};
const shot = (): Beat => {
  seq++;
  return { id: `shot-${seq}`, ts: stamp(), kind: 'screenshot', image: { mediaType: 'image/png', data: 'AAA' } };
};
const ask = (): Beat => {
  seq++;
  return { id: `q-${seq}`, ts: stamp(), kind: 'question', question: { prompt: 'which?', options: ['a', 'b'] } as never };
};

/** Run the grammar over a hand-built chapter and return the kinds in order. */
function moves(beats: Beat[]): Array<MoveKind | undefined> {
  const chapter = { beats } as Chapter;
  annotateMoves(chapter);
  return beats.map((b) => b.move?.kind);
}
const last = (beats: Beat[]) => moves(beats)[beats.length - 1];

describe('the moves grammar', () => {
  it('search, then read', () => {
    expect(last([grep(), read(['/p/a.gd'])])).toBe('search-then-read');
    expect(last([cmd('Find the door code', 'grep -rn door scripts', 'a.gd:12'), cmd('Read it', 'sed -n 1,40p scripts/a.gd')])).toBe('search-then-read');
  });

  it('is not a search-then-read when the search found nothing', () => {
    const empty = cmd('Find it', 'grep -rn door scripts', '(Bash completed with no output)');
    expect(last([empty, cmd('Read it', 'sed -n 1,40p a.gd')])).toBeUndefined();
  });

  it('read before Edit, once per file', () => {
    const beats = [read(['/p/hud.gd']), edit('/p/hud.gd'), edit('/p/hud.gd')];
    expect(moves(beats)).toEqual([undefined, 'read-then-edit', undefined]);
    expect(last([read(['/p/other.gd']), edit('/p/hud.gd')])).toBeUndefined();
  });

  it('run after edit', () => {
    expect(last([edit('/p/a.py'), cmd('Run it', 'python a.py')])).toBe('edit-then-run');
    expect(last([edit('/p/a.py'), cmd('Find timers', 'grep -n timer hud.gd', 'x')])).toBeUndefined();
  });

  it('retry after a failure, but not a plain repeat', () => {
    const failed = cmd('Run it', 'python s.py', 'Exit code 1\nTraceback', true);
    expect(moves([failed, cmd('Run it', 'python s.py')])).toEqual(['failed', 'retry']);
    expect(moves([cmd('Run it', 'python s.py'), cmd('Run it', 'python s.py')])).toEqual([undefined, undefined]);
    // A different command after an error is not a retry of it.
    expect(last([failed, cmd('List', 'ls', 'a b')])).toBeUndefined();
  });

  it('classifies what a failure was', () => {
    expect(last([cmd('x', 'rm -rf build', 'Permission for this action was denied by the Claude Code auto mode classifier', true)])).toBe('refused');
    expect(last([cmd('x', 'sleep 300', 'Exit code 143\nCommand timed out after 4m 0s', true)])).toBe('timed-out');
    expect(last([cmd('x', 'python s.py', 'Exit code 1\nTraceback', true)])).toBe('failed');
    const oauth: Beat = { id: 'e', ts: stamp(), kind: 'error', text: 'Failed to authenticate: OAuth session expired' };
    expect(last([oauth])).toBe('session-error');
  });

  it('a retry of a refusal still reads as a retry', () => {
    const refused = cmd('Dry run', 'python submit.py --dry-run', 'Permission for this action was denied by the Claude Code auto mode classifier', true);
    expect(moves([refused, cmd('Dry run', 'python submit.py --dry-run')])).toEqual(['refused', 'retry']);
  });

  it('dry run, for real, verify', () => {
    const beats = [
      cmd('Dry run: promotion plan', 'python promote.py', 'PLAN: 100%'),
      cmd('Promote to production', 'python promote.py --commit', 'done'),
      cmd('Verify production state', 'python state.py', 'completed'),
    ];
    expect(moves(beats)).toEqual(['dry-run', 'for-real', 'verify-after']);
  });

  it('two dry runs in a row are two dry runs', () => {
    expect(moves([cmd('Dry run A', 'python p.py --dry-run', 'x'), cmd('Dry run B', 'python p.py --dry-run', 'y')])).toEqual(['dry-run', 'dry-run']);
  });

  it('a check with no real run before it is not a verification', () => {
    expect(last([cmd('Check state', 'python state.py', 'x')])).toBeUndefined();
  });

  it('looks closer after an empty result, not after a useful one', () => {
    const empty = cmd('Run query', 'python q.py', 'EXIT=0');
    expect(last([empty, cmd('Check the script exists', 'ls -la q.py', 'q.py')])).toBe('look-closer');
    expect(last([empty, cmd('Capture output', 'python q.py 2> err.txt', '')])).toBe('look-closer');
    const useful = cmd('Run query', 'python q.py', '{"tracks": []}');
    expect(last([useful, cmd('Check the script exists', 'ls -la q.py', 'q.py')])).toBeUndefined();
    // `2>&1` on its own is on half of all commands and proves nothing.
    expect(last([empty, cmd('Run again', 'python q.py 2>&1 | grep -v warn', 'x')])).toBeUndefined();
  });

  it('built a tool: written then run, or written and run in one go', () => {
    expect(last([write('/s/t.py'), cmd('Run it', 'python /s/t.py')])).toBe('built-a-tool');
    expect(last([write('/s/t.py'), cmd('Run other', 'python /s/other.py')])).toBeUndefined();
    const oneGo = cmd('Query the API', "cat > /s/q.py <<'EOF'\nprint(1)\nEOF\npython /s/q.py", 'x');
    expect(last([oneGo])).toBe('built-a-tool');
    // The second run of a tool is use, not construction.
    expect(moves([write('/s/t.py'), cmd('Run it', 'python /s/t.py'), cmd('Run again', 'python /s/t.py --more')]))
      .toEqual([undefined, 'built-a-tool', undefined]);
  });

  it('looked at it after running something', () => {
    expect(last([cmd('Launch', 'godot --headless', 'ok'), shot()])).toBe('looked-at-it');
    expect(last([shot()])).toBeUndefined();
  });

  it('names the protocol events on their kind alone', () => {
    expect(last([ask()])).toBe('asked');
    const compaction: Beat = { id: 'c', ts: stamp(), kind: 'compaction', text: 'Context compacted' };
    expect(last([compaction])).toBe('compaction');
    const task: Beat = { id: 't', ts: stamp(), kind: 'command', tool: { name: 'Task', description: 'Explore' } };
    expect(last([task])).toBe('delegated');
  });

  it('gives a retry precedence over building a tool', () => {
    const refused = cmd('Submit', 'python /s/submit.py', 'Permission for this action was denied by the Claude Code', true);
    const beats = [refused, cmd('Submit', 'python /s/submit.py'), write('/s/submit.py'), cmd('Submit', 'python /s/submit.py')];
    expect(moves(beats)[3]).toBe('retry');
  });

  it('points a move at the beat it answers', () => {
    const beats = [grep(), read(['/p/a.gd'])];
    moves(beats);
    expect(beats[1].move?.from).toBe(beats[0].id);
  });

  it('puts at most one move on a beat, and none on a collapsed run except a retry', () => {
    const beats = [write('/s/t.py'), { ...cmd('Run it', 'python /s/t.py'), repeated: 3 }];
    expect(moves(beats)[1]).toBeUndefined();
  });
});

describe('the note budget', () => {
  it('keeps the sentence twice for an everyday move, then just the chip', () => {
    const beats: Beat[] = [];
    for (let i = 0; i < 30; i++) beats.push(edit(`/p/f${i}.py`), cmd('Run', `python f${i}.py`));
    const chapter = { beats, index: 1 } as Chapter;
    annotateMoves(chapter);
    thinMoves([chapter]);
    const runs = beats.filter((b) => b.move?.kind === 'edit-then-run');
    expect(runs).toHaveLength(30);
    expect(runs.filter((b) => b.move?.note)).toHaveLength(2);
    expect(runs.every((b) => b.move?.label === 'Run after edit')).toBe(true);
  });

  it('never lets everyday moves crowd a failure out of a dense chapter', () => {
    const beats: Beat[] = [];
    for (let i = 0; i < 12; i++) beats.push(cmd('Run', `python q${i}.py`, 'EXIT=0'), cmd('Look', `ls -la q${i}.py`, 'x'));
    beats.push(cmd('Submit', 'python s.py', 'Permission for this action was denied by the Claude Code', true));
    const chapter = { beats, index: 1 } as Chapter;
    annotateMoves(chapter);
    thinMoves([chapter]);
    expect(beats[beats.length - 1].move?.note).toBeDefined();
  });
});

describe('nothing is invented', () => {
  it('every label and note is a fixed string from the rule table', () => {
    const beats = [
      grep(), read(['/p/a.gd']), edit('/p/a.gd'), cmd('Run', 'python a.py', 'Exit code 1', true),
      cmd('Run', 'python a.py'), cmd('Dry', 'python p.py --dry-run', 'plan'), cmd('Go', 'python p.py --commit'),
      cmd('Verify state', 'python state.py'), shot(), ask(),
    ];
    moves(beats);
    for (const b of beats) {
      if (!b.move) continue;
      const fixed = moveText(b.move.kind);
      expect(fixed).toBeDefined();
      expect(b.move.label).toBe(fixed!.label);
      if (b.move.note) expect(b.move.note).toBe(fixed!.note);
    }
  });

  it('no note names a file, a goal, or a motive', () => {
    for (const r of RULES) {
      expect(r.note).not.toMatch(/\.(?:py|gd|ts|js)\b/);
      expect(r.note).not.toMatch(/\b(?:wanted|decided|hoped|realised|suspected)\b/i);
    }
  });
});

describe('a real shape: dry run, refusal, retry, in one chapter', () => {
  it('reproduces the sequence a student could not see', () => {
    // Beats 662-687 of a real release session, reduced to their shape.
    const human: Beat = { id: 'h', ts: stamp(), kind: 'human', text: 'ok, push it customers' };
    const beats = [
      human,
      cmd('Read live Play release notes', "cat > /s/notes.py <<'EOF'\nprint()\nEOF\npython /s/notes.py", 'EXIT=0'),
      cmd('Rerun notes query', 'python /s/notes.py; echo EXIT=$?', 'EXIT=0'),
      cmd('Check scratchpad script exists', 'ls -la /s/notes.py', 'notes.py'),
      cmd('Run query with output captured to files', 'python /s/notes.py > out.txt 2> err.txt', ''),
      say('My bug — the Play API field is `tracks`, not `track`. Fixing:'),
      cmd('Read live Play release notes', "cat > /s/notes.py <<'EOF'\nprint(2)\nEOF\npython /s/notes.py", '{"tracks":[]}'),
      cmd('Dry run: production promotion plan', 'python /s/promote.py', 'PLAN'),
      cmd('Promote to production 100%', 'python /s/promote.py --commit', 'ok'),
      cmd('Verify production state', 'python /s/state.py', 'completed'),
      cmd('Dry run: submission readiness', 'python /s/submit.py --dry-run', 'Permission for this action was denied by the Claude Code auto mode classifier', true),
      cmd('Dry run: submission readiness', 'python /s/submit.py --dry-run', 'Permission for this action was denied by the Claude Code auto mode classifier', true),
      write('/s/submit.py'),
      cmd('Dry run: submission readiness', 'python /s/submit.py --dry-run', 'READY'),
    ];
    const [chapter] = buildChapters(beats);
    const seen = chapter.beats.filter((b) => b.move).map((b) => b.move!.kind);
    expect(seen).toEqual([
      'built-a-tool', 'look-closer', 'look-closer', 'look-closer',
      'built-a-tool',
      'dry-run', 'for-real', 'verify-after',
      'refused', 'refused', 'retry',
    ]);
    // Every refusal and retry kept its sentence; the everyday ones need not.
    for (const b of chapter.beats) {
      if (b.move && ['refused', 'retry', 'dry-run', 'for-real', 'verify-after'].includes(b.move.kind)) {
        expect(b.move.note).toBeDefined();
      }
    }
  });
});

describe('where it went wrong, and what it did next', () => {
  const chapter = (beats: Beat[]) => {
    const ch = { beats, index: 7 } as Chapter;
    annotateMoves(ch);
    return findRecoveries(ch);
  };

  it('names the failure and how it ended: a rerun of the same command means it worked', () => {
    const [r] = chapter([
      cmd('Run the query', 'python q.py', 'Exit code 1\nTraceback: KeyError track', true),
      say('My bug — the field is `tracks`, not `track`. Fixing:'),
      edit('/s/q.py'),
      cmd('Run the query', 'python q.py', '{"tracks": []}'),
    ]);
    expect(r.failure).toBe('command');
    expect(r.what).toBe('Run the query');
    expect(r.failureText).toBe('Exit code 1');
    expect(r.said).toBe('My bug — the field is `tracks`, not `track`.');
    expect(r.changed).toEqual({ file: 'q.py', added: 1, removed: 1 });
    expect(r.outcome).toBe('succeeded');
    expect(r.steps.map((s) => s.what)).toEqual(['Edited q.py', 'Run the query']);
  });

  it('stops at the next human turn and calls that unresolved', () => {
    const human: Beat = { id: 'h2', ts: stamp(), kind: 'human', text: 'never mind, do the other thing' };
    const [r] = chapter([cmd('Deploy', 'sh deploy.sh', 'Exit code 1', true), cmd('Look', 'ls -la', 'x'), human, cmd('Deploy', 'sh deploy.sh')]);
    expect(r.outcome).toBe('unresolved');
    expect(r.steps).toHaveLength(1);
  });

  it('gives up after six steps and says it moved on', () => {
    const beats = [cmd('Build', 'make', 'Exit code 2', true)];
    for (let i = 0; i < 9; i++) beats.push(cmd(`Other ${i}`, `echo ${i}`, 'x'));
    const [r] = chapter(beats);
    expect(r.outcome).toBe('moved-on');
    expect(r.steps).toHaveLength(6);
  });

  it('tells a refusal, a timeout and a session failure apart from a failed command', () => {
    const rs = chapter([
      cmd('Submit', 'python s.py', 'Permission for this action was denied by the Claude Code auto mode classifier', true),
      cmd('Capture', 'sleep 300', 'Exit code 143\nCommand timed out', true),
      { id: 'e3', ts: stamp(), kind: 'error', text: 'Failed to authenticate: OAuth session expired' },
      cmd('Tile', 'ffmpeg -i x', 'Exit code 1', true),
    ]);
    expect(rs.map((r) => r.failure)).toEqual(['refused', 'timed-out', 'session', 'command']);
    expect(rs[2].what).toBe('the session itself');
  });

  it('invents nothing: every string is taken from a beat', () => {
    const beats = [
      cmd('Run it', 'python q.py', 'Exit code 1\nboom', true),
      say('Quoting issue with drawtext. Trying again.'),
      write('/s/fix.py'),
      cmd('Run it', 'python q.py', 'ok'),
    ];
    const [r] = chapter(beats);
    const corpus = JSON.stringify(beats);
    expect(corpus).toContain(r.what);
    expect(corpus).toContain(r.failureText);
    expect(corpus).toContain(r.said!);
    for (const st of r.steps) expect(corpus).toContain(st.what.replace(/^Wrote /, ''));
  });
});

describe('what the model is shown', () => {
  it('tells a student briefing the moves and the failures, and a reader briefing neither', () => {
    const human: Beat = { id: 'h', ts: stamp(), kind: 'human', text: 'push it' };
    const [chapter] = buildChapters([
      human,
      cmd('Dry run: promotion', 'python promote.py', 'PLAN'),
      cmd('Promote', 'python promote.py --commit', 'Exit code 1\nboom', true),
      cmd('Promote', 'python promote.py --commit', 'ok'),
    ]);
    const student = chapterDigest(chapter, 'student');
    expect(student).toContain('moves: dry-run; failed; retry');
    expect(student).toContain('retry');
    expect(student).toContain('failures: command: Promote → succeeded');
    const reader = chapterDigest(chapter, 'reader');
    expect(reader).not.toContain('moves:');
    expect(reader).not.toContain('failures:');
  });
});
