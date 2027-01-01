/**
 * A project's sessions, told as one story.
 *
 * Work does not respect session boundaries. A game gets built over five
 * sittings across two weeks, and each one on its own reads as a fragment: the
 * middle sessions open with no context and end with nothing resolved. Merging
 * them restores the arc, and it also gives a reason to keep sessions past the
 * thirty days after which Claude Code deletes them.
 */

import { basename } from 'node:path';
import { buildPlaybackFrom, learnFromFile, type BuildOptions, type BuildResult } from './build.ts';
import type { Chapter, Playback, SessionMeta } from './model.ts';
import { parseSession } from './parse.ts';
import { loadTerms, Redactor } from './redact.ts';

export interface SeriesResult {
  playback: Playback;
  sources: Array<{ id: string; title: string; startedAt: string; chapters: number }>;
  imageBytes: number;
}

/** Build one playback from several session files, in the order they happened. */
export async function buildSeries(
  files: string[],
  opts: Omit<BuildOptions, 'file'>,
  log: (line: string) => void = () => {},
): Promise<SeriesResult> {
  if (files.length === 0) throw new Error('No sessions to build a series from.');

  // One redactor for the whole run. Given a redactor per session, `<SECRET_1>`
  // would name a different secret in each one, and the merged report would add
  // those counts together as though they were the same value. Sharing it also
  // makes redaction stronger: a key first seen in the fifth session is removed
  // from the first session's prose too.
  const projectPath = (await parseSession(files[0])).meta.project;
  const redactor = new Redactor({
    mode: opts.redactMode,
    terms: opts.termsFile ? loadTerms(opts.termsFile) : [],
    projectPath,
  });

  // Learn from every session before building any of them. This streams and
  // keeps nothing, so the alternative — holding every parsed session in memory
  // until the last one has been read — is avoided.
  for (const file of files) {
    log(`  reading ${basename(file)}…`);
    await learnFromFile(file, redactor);
  }

  const built: BuildResult[] = [];
  for (const file of files) {
    const parsed = await parseSession(file);
    if (parsed.records.length === 0) {
      log(`  skipping ${basename(file)}: nothing on the main path`);
      continue;
    }
    built.push(await buildPlaybackFrom(parsed, { ...opts, redactor }));
  }

  if (built.length === 0) throw new Error('Every session was empty; nothing to tell.');

  built.sort(
    (a, b) => Date.parse(a.playback.session.startedAt) - Date.parse(b.playback.session.startedAt),
  );

  const chapters: Chapter[] = [];
  const sources: SeriesResult['sources'] = [];
  let imageBytes = 0;

  for (const { playback, imageBytes: bytes } of built) {
    imageBytes += bytes;
    sources.push({
      id: playback.session.id,
      title: playback.session.title,
      startedAt: playback.session.startedAt,
      chapters: playback.chapters.length,
    });
    const sourceNo = sources.length;
    const pre = `s${sourceNo}-`;
    for (const c of playback.chapters) {
      // Renumber so the merged story reads as one sequence, and keep the
      // session it came from so the viewer can say where a milestone sits.
      // Beat ids restart per session, so they are prefixed, and every record
      // that points at a beat or a chapter is repointed with them.
      const index = chapters.length + 1;
      chapters.push({
        ...c,
        index,
        id: `ch-${index}`,
        beats: c.beats.map((b) => ({ ...b, id: pre + b.id })),
        moments: c.moments.map((m) => (m.beatId ? { ...m, beatId: pre + m.beatId } : m)),
        recoveries: c.recoveries?.map((r) => ({
          ...r,
          id: pre + r.id,
          chapterIndex: index,
          failedBeatId: pre + r.failedBeatId,
          resolvedBeatId: r.resolvedBeatId ? pre + r.resolvedBeatId : undefined,
          steps: r.steps.map((st) => ({ ...st, beatId: pre + st.beatId })),
        })),
        sourceSessionId: playback.session.id,
        sourceSessionTitle: playback.session.title,
      });
    }
  }

  const first = built[0].playback;
  const last = built[built.length - 1].playback;

  const session: SessionMeta = {
    ...first.session,
    id: `series-${first.session.projectName}`,
    title: first.session.projectName,
    startedAt: first.session.startedAt,
    endedAt: last.session.endedAt,
    wallClockMs: Date.parse(last.session.endedAt) - Date.parse(first.session.startedAt),
    activeMs: built.reduce((n, b) => n + b.playback.session.activeMs, 0),
    models: [...new Set(built.flatMap((b) => b.playback.session.models))],
    claudeVersions: [...new Set(built.flatMap((b) => b.playback.session.claudeVersions))],
    tokens: built.reduce(
      (t, b) => ({
        input: t.input + b.playback.session.tokens.input,
        output: t.output + b.playback.session.tokens.output,
        cacheRead: t.cacheRead + b.playback.session.tokens.cacheRead,
        cacheWrite: t.cacheWrite + b.playback.session.tokens.cacheWrite,
      }),
      { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ),
    sourceBytes: built.reduce((n, b) => n + b.playback.session.sourceBytes, 0),
    subagentCount: built.reduce((n, b) => n + b.playback.session.subagentCount, 0),
    // Liveness belongs to the last sitting, not the first. Spreading `first`
    // would report a series as finished while its newest session is still
    // being written.
    stillOpen: last.session.stillOpen,
    ageMinutes: last.session.ageMinutes,
    sourceRecords: built.reduce((n, b) => n + (b.playback.session.sourceRecords ?? 0), 0),
  };

  const files_ = [...new Set(built.flatMap((b) => b.playback.synopsis.filesTouched))];
  const totals = built.reduce(
    (t, b) => {
      const x = b.playback.synopsis.totals;
      return {
        chapters: chapters.length,
        beats: t.beats + x.beats,
        commands: t.commands + x.commands,
        lookups: t.lookups + x.lookups,
        edits: t.edits + x.edits,
        screenshots: t.screenshots + x.screenshots,
        questions: t.questions + x.questions,
        errors: t.errors + x.errors,
      };
    },
    { chapters: 0, beats: 0, commands: 0, lookups: 0, edits: 0, screenshots: 0, questions: 0, errors: 0 },
  );

  const playback: Playback = {
    version: 1,
    session,
    synopsis: {
      headline: session.title,
      firstPrompt: first.synopsis.firstPrompt,
      phaseSequence: chapters.map((c) => c.phase).filter((p, i, a) => i === 0 || p !== a[i - 1]),
      phaseMix: mergeMix(chapters, totals.beats),
      filesTouched: files_,
      totals,
      recoveries: chapters.some((c) => c.recoveries?.length) ? chapters.flatMap((c) => c.recoveries ?? []) : undefined,
    },
    chapters,
    redactions: redactor.report(),
    redactionMode: opts.redactMode,
    share: built[0].playback.share,
    stats: built.reduce(
      (t, b) => ({
        lines: t.lines + b.playback.stats.lines,
        parsed: t.parsed + b.playback.stats.parsed,
        unparseable: t.unparseable + b.playback.stats.unparseable,
        skippedTypes: mergeCounts(t.skippedTypes, b.playback.stats.skippedTypes),
        mainPathRecords: t.mainPathRecords + b.playback.stats.mainPathRecords,
        offPathRecords: t.offPathRecords + b.playback.stats.offPathRecords,
      }),
      { lines: 0, parsed: 0, unparseable: 0, skippedTypes: {}, mainPathRecords: 0, offPathRecords: 0 },
    ),
    generatedAt: new Date().toISOString(),
  };

  return { playback, sources, imageBytes };
}

function mergeMix(chapters: Chapter[], totalBeats: number): Playback['synopsis']['phaseMix'] {
  const order = ['investigate', 'implement', 'verify', 'deliver', 'discuss'] as const;
  return order
    .map((phase) => {
      const own = chapters.filter((c) => c.phase === phase);
      const beats = own.reduce((n, c) => n + c.beats.length, 0);
      return { phase, chapters: own.length, beats, share: totalBeats ? beats / totalBeats : 0 };
    })
    .filter((m) => m.chapters > 0);
}

/** Add one map of counts into another, so no session's skipped types are lost. */
function mergeCounts(
  into: Record<string, number>,
  from: Record<string, number>,
): Record<string, number> {
  for (const [k, n] of Object.entries(from)) into[k] = (into[k] ?? 0) + n;
  return into;
}
