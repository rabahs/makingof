/**
 * Terminal replay.
 *
 * Existing tools (asciinema, VHS, Terminalizer) replay a *recording*. We have
 * no recording: the model never typed anything, it emitted a tool call. What we
 * do have is better in one way and worse in another.
 *
 *   Real:      the command text, its output, and how long it actually took.
 *   Invented:  the pace of the keystrokes.
 *
 * So the typing is a reconstruction and is labelled as one, while the waits are
 * true. Long waits are compressed, because a command that really took four
 * minutes must not cost the viewer four minutes, and the true figure is shown
 * rather than silently faked.
 *
 * The output is a plan of three numbers per command, small enough to embed, and
 * an asciicast v2 writer so the same data opens in asciinema-player, converts
 * to a GIF with `agg`, or feeds a video pipeline.
 */

import type { Beat, Chapter } from './model.ts';

/** ESC, written this way so no control byte appears in the source. */
const ESC = String.fromCharCode(27);

/** Timing for one command, in milliseconds. */
export interface CastStep {
  /** How long the command takes to "type". */
  typeMs: number;
  /** How long to hold before the output appears. */
  waitMs: number;
  /** Set when the real duration was compressed, e.g. "ran for 4m 36s". */
  waitLabel?: string;
  /** The command failed. */
  failed?: boolean;
}

export interface CastOptions {
  /** Milliseconds per character while typing. */
  msPerChar?: number;
  /** Longest the typing of one command may take. */
  maxTypeMs?: number;
  /** Longest we will sit waiting for any single command. */
  maxWaitMs?: number;
}

const DEFAULTS = { msPerChar: 22, maxTypeMs: 3000, maxWaitMs: 2500 };

function humanDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

/** A command line is one line: the rest is a heredoc or a chained clause. */
export function firstLine(detail: string): string {
  const line = (detail ?? '').split('\n')[0].trim();
  return line.length > 220 ? `${line.slice(0, 217)}…` : line;
}

/** The timing plan for one command beat. */
export function planStep(beat: Beat, opts: CastOptions = {}): CastStep {
  const { msPerChar, maxTypeMs, maxWaitMs } = { ...DEFAULTS, ...opts };
  const command = firstLine(beat.tool?.detail ?? '');
  const real = beat.tool?.durationMs ?? 0;

  const typeMs = Math.min(maxTypeMs, Math.max(300, command.length * msPerChar));
  const waitMs = Math.min(maxWaitMs, Math.max(120, real));

  return {
    typeMs,
    waitMs,
    // Only claim a compression when one actually happened and is noticeable.
    waitLabel: real > maxWaitMs + 1000 ? `ran for ${humanDuration(real)}` : undefined,
    failed: beat.kind === 'error' || beat.tool?.isError ? true : undefined,
  };
}

/** Attach a timing plan to every command beat in a chapter. */
export function planChapter(chapter: Chapter, opts: CastOptions = {}): void {
  for (const beat of chapter.beats) {
    if (beat.kind !== 'command' && beat.kind !== 'error') continue;
    if (!beat.tool?.detail) continue;
    beat.cast = planStep(beat, opts);
  }
}

export interface CastLine {
  command: string;
  output: string;
  step: CastStep;
  /** What it was trying to do, in the model's own words. */
  goal?: string;
  /** What the command does, in plain English. */
  plain?: string;
}

/**
 * One caption, timed to the command it explains.
 *
 * This is deliberately a subtitle track and not a side panel. The same cues
 * drive the on-screen explanation now, export as WebVTT for a video, and give
 * a narrator its script and timings later, so the explanation only has to be
 * written once.
 */
export interface Caption {
  /** Seconds from the start of the replay. */
  start: number;
  end: number;
  goal: string;
  plain: string;
  failed?: boolean;
  /**
   * Seconds a person needs to actually read this cue.
   *
   * Kept separate from `start`/`end` because they answer different questions.
   * The cue's span says which command is on screen; `readSecs` says how long
   * the replay must hold before moving on. A search that finished in 32ms
   * would otherwise flash its explanation for under a second.
   */
  readSecs: number;
}

/** Reading time for a cue: unhurried, and never so long it feels stuck. */
export function readingSeconds(text: string): number {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  // ~185 words a minute, plus a beat to look up from the terminal.
  return Math.min(7, Math.max(2.4, 0.9 + words * 0.325));
}

/** The commands of a chapter, in order, with their timing. */
export function castLines(chapter: Chapter, opts: CastOptions = {}): CastLine[] {
  const out: CastLine[] = [];
  for (const beat of chapter.beats) {
    if (beat.kind !== 'command' && beat.kind !== 'error') continue;
    const command = firstLine(beat.tool?.detail ?? '');
    if (!command) continue;
    out.push({
      command,
      output: beat.tool?.resultPreview ?? '',
      step: beat.cast ?? planStep(beat, opts),
      goal: beat.tool?.description,
      plain: beat.explain?.headline,
    });
  }
  return out;
}

/**
 * Serialise to asciicast v2.
 *
 * The format is a JSON header line followed by one `[time, "o", data]` line per
 * event. Writing it means the same replay opens in asciinema-player, converts
 * to a GIF with `agg`, or feeds a video pipeline, none of which we have to
 * build ourselves.
 */
export function toAsciicast(
  lines: CastLine[],
  meta: { title: string; prompt?: string; width?: number; height?: number },
): string {
  const prompt = meta.prompt ?? '~ $ ';
  const width = meta.width ?? 100;
  const height = meta.height ?? 30;

  const events: string[] = [];
  let t = 0.4;
  const at = (data: string) => events.push(JSON.stringify([Number(t.toFixed(3)), 'o', data]));

  for (const line of lines) {
    at(prompt);
    // Type the command out, spreading the plan's budget over its characters.
    const per = line.step.typeMs / Math.max(1, line.command.length) / 1000;
    for (const ch of line.command) {
      t += per;
      at(ch);
    }
    t += 0.12;
    at('\r\n');

    t += line.step.waitMs / 1000;
    if (line.step.waitLabel) {
      at(`${ESC}[2m[${line.step.waitLabel}]${ESC}[0m\r\n`);
    }
    if (line.output) {
      const colour = line.step.failed ? `${ESC}[31m` : `${ESC}[2m`;
      at(`${colour}${line.output.replace(/\n/g, '\r\n')}${ESC}[0m\r\n`);
    }
    t += 0.35;
  }
  at(prompt);

  const header = JSON.stringify({
    version: 2,
    width,
    height,
    timestamp: Math.floor(Date.now() / 1000),
    title: meta.title,
    env: { TERM: 'xterm-256color', SHELL: '/bin/zsh' },
  });
  return `${header}\n${events.join('\n')}\n`;
}

/**
 * The same events as the asciicast, kept as data rather than serialised.
 * The player consumes these directly, which means the in-page replay is driven
 * by exactly the file we write to disk rather than a parallel implementation.
 */
export function castEvents(
  lines: CastLine[],
  prompt = '~ $ ',
): { events: Array<[number, string]>; duration: number } {
  const text = toAsciicast(lines, { title: '', prompt });
  const rows = text.trimEnd().split('\n').slice(1);
  const events = rows.map((row) => JSON.parse(row) as [number, string, string])
    .map(([t, , data]) => [t, data] as [number, string]);
  const duration = events.length ? events[events.length - 1][0] + 0.6 : 0;
  return { events, duration };
}

/**
 * Caption cues, on the same clock as the asciicast.
 *
 * A cue opens when its command starts typing and closes when the next one
 * does, so at any moment the caption names the command on screen.
 */
export function castCaptions(lines: CastLine[], prompt = '~ $ '): Caption[] {
  const { events } = castEvents(lines, prompt);
  const starts: number[] = [];
  for (let i = 0; i < events.length; i++) {
    if (events[i][1] === prompt) starts.push(events[i][0]);
  }

  const captions: Caption[] = [];
  for (let i = 0; i < lines.length; i++) {
    const start = starts[i];
    if (start === undefined) break;
    // The last cue runs to the closing prompt, or a little past the last event.
    const end = starts[i + 1] ?? (events.length ? events[events.length - 1][0] + 0.6 : start + 2);
    const goal = lines[i].goal?.trim();
    const plain = lines[i].plain?.trim();
    if (!goal && !plain) continue;
    const lead = goal || plain || '';
    const sub = goal && plain && plain !== goal ? plain : '';
    captions.push({
      start,
      end,
      goal: lead,
      plain: sub,
      failed: lines[i].step.failed,
      readSecs: readingSeconds(`${lead} ${sub}`),
    });
  }
  return captions;
}

function vttTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

/**
 * WebVTT, so the same captions load into a video player or YouTube without
 * being rewritten. Nothing here is specific to this project's viewer.
 */
export function toWebVTT(captions: Caption[]): string {
  const cues = captions.map((c, i) => {
    const body = [c.goal, c.plain].filter(Boolean).join('\n');
    return `${i + 1}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${body}\n`;
  });
  return `WEBVTT\n\n${cues.join('\n')}`;
}

/** Total wall time of a replay, in milliseconds. */
export function castDuration(lines: CastLine[]): number {
  return lines.reduce((n, l) => n + l.step.typeMs + l.step.waitMs + 470, 400);
}
