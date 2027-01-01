/**
 * The build pipeline: parse -> redact -> filter -> story -> Playback.
 *
 * Redaction is wired in before the filter so no later stage, and no model
 * call, ever sees raw session content.
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Audience, Beat, Mode, Playback, RedactionEntry } from './model.ts';
import { profileFor, viewFor } from './modes.ts';
import { buildBeats } from './filter.ts';
import { parseSession, type ParsedSession } from './parse.ts';
import type { RawRecord } from './types.ts';
import { planChapter } from './terminal.ts';
import { resolvePolicy, type ImageMode } from './policy.ts';
import { loadTerms, Redactor, type RedactMode } from './redact.ts';
import type { EngineName } from './story/engine.ts';
import { buildChapters, buildSynopsis } from './story/heuristic.ts';

export type { ImageMode } from './policy.ts';

export interface BuildOptions {
  file: string;
  redactMode: RedactMode;
  images: ImageMode;
  /** The output is meant to leave this machine; forces images off. */
  share?: boolean;
  /** Who the page is for (modes.ts). Absent means the overview, and no `view` on the playback. */
  mode?: Mode;
  /** The older name for the same thing; `mode` wins when both are given. */
  audience?: Audience;
  engine: EngineName;
  /** Path to the user's redact.json term list. */
  termsFile?: string;
  /** Max image width in pixels when embedding. */
  maxImageWidth?: number;
}

export interface BuildResult {
  playback: Playback;
  /** Bytes of base64 image data kept. */
  imageBytes: number;
  /**
   * Screenshots kept at their original size because they could not be
   * processed: the image library failed to load, or an image would not
   * decode. Reported rather than swallowed, because a page that is three
   * times larger than expected with nobody saying why is a bug report.
   */
  imagesUnprocessed: number;
  /** Why, when it was the library rather than one image. */
  imageLibraryError?: string;
}

interface ShrinkResult {
  bytes: number;
  unprocessed: number;
  libraryError?: string;
}

/** Downscale embedded screenshots so the page stays a reasonable size. */
async function shrinkImages(beats: Beat[], maxWidth: number): Promise<ShrinkResult> {
  let sharp: (typeof import('sharp'))['default'] | undefined;
  let libraryError: string | undefined;
  try {
    sharp = (await import('sharp')).default;
  } catch (err) {
    sharp = undefined;
    libraryError = err instanceof Error ? err.message : String(err);
  }

  let bytes = 0;
  let unprocessed = 0;
  for (const beat of beats) {
    if (!beat.image?.data) continue;
    if (!sharp) {
      bytes += beat.image.data.length;
      unprocessed++;
      continue;
    }
    try {
      const input = Buffer.from(beat.image.data, 'base64');
      const img = sharp(input);
      const meta = await img.metadata();
      const out = await img
        .resize({ width: Math.min(maxWidth, meta.width ?? maxWidth), withoutEnlargement: true })
        .jpeg({ quality: 72 })
        .toBuffer();
      beat.image = {
        mediaType: 'image/jpeg',
        data: out.toString('base64'),
        width: Math.min(maxWidth, meta.width ?? maxWidth),
        height: meta.height && meta.width
          ? Math.round((meta.height * Math.min(maxWidth, meta.width)) / meta.width)
          : undefined,
      };
      bytes += beat.image.data.length;
    } catch {
      bytes += beat.image.data.length;
      unprocessed++;
    }
  }
  return { bytes, unprocessed, libraryError };
}

/**
 * Walk the fields that carry human or model text and let the redactor collect
 * every secret it can recognise. Images are skipped on purpose: base64 is both
 * enormous and a false-positive machine for entropy checks.
 */
function feedRecord(rec: RawRecord, redactor: Redactor): void {
  const feed = (v: unknown): void => {
    if (typeof v === 'string') redactor.learn(v);
  };

  const content = rec.message?.content;
  if (typeof content === 'string') feed(content);
  else if (Array.isArray(content)) {
    for (const block of content) {
      feed(block.text);
      if (block.input) for (const v of Object.values(block.input)) feed(v);
      if (typeof block.content === 'string') feed(block.content);
      else if (Array.isArray(block.content)) {
        for (const inner of block.content) if (inner.type !== 'image') feed(inner.text);
      }
    }
  }
  const result = rec.toolUseResult as Record<string, unknown> | undefined;
  if (result && typeof result === 'object') {
    for (const [key, v] of Object.entries(result)) {
      if (key === 'originalFile' || key === 'content') continue;
      feed(v);
    }
  }
}

function learnSecrets(parsed: ParsedSession, redactor: Redactor): void {
  for (const rec of parsed.records) feedRecord(rec, redactor);
}

/**
 * Teach a redactor every secret in a transcript without keeping the transcript.
 *
 * A series shares one redactor across sessions so that a key means the same
 * placeholder everywhere. Learning has to happen before the first session is
 * built, which would otherwise mean holding every parsed session in memory at
 * once. This streams instead and retains nothing: no records, no chain
 * reconstruction, just the strings.
 */
export async function learnFromFile(file: string, redactor: Redactor): Promise<void> {
  const rl = createInterface({
    input: createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    let rec: RawRecord;
    try {
      rec = JSON.parse(line) as RawRecord;
    } catch {
      continue;
    }
    feedRecord(rec, redactor);
  }
}

/**
 * Build from a session that is already parsed, using a redactor the caller
 * owns. A series passes one redactor through every session so a secret keeps
 * the same placeholder across the whole run; a single build makes its own.
 *
 * The caller is responsible for having taught the redactor first.
 */
export async function buildPlaybackFrom(
  parsed: ParsedSession,
  opts: Omit<BuildOptions, 'file'> & { redactor: Redactor },
): Promise<BuildResult> {
  const { redactor } = opts;

  // Applied here rather than trusted from the caller, so no route into this
  // function can produce a share build that still carries screenshots.
  const policy = resolvePolicy({
    redact: opts.redactMode,
    images: opts.images,
    share: opts.share,
  });

  // Session metadata is content too: titles and paths leak.
  const meta = {
    ...parsed.meta,
    title: redactor.text(parsed.meta.title),
    project: redactor.text(parsed.meta.project),
    projectName: redactor.text(parsed.meta.projectName),
    cwd: redactor.text(parsed.meta.cwd),
    sourceFile: redactor.text(parsed.meta.sourceFile),
  };

  const { beats } = buildBeats(parsed, {
    redactor,
    keepImages: policy.images === 'keep',
  });

  const shrunk = await shrinkImages(beats, opts.maxImageWidth ?? 800);

  const chapters = buildChapters(beats);
  // Attach replay timing, so the viewer can run the terminal without shipping
  // a second copy of the commands.
  for (const chapter of chapters) planChapter(chapter);
  const synopsis = buildSynopsis(chapters, meta.title);

  const redactions: RedactionEntry[] = redactor.report();

  const playback: Playback = {
    version: 1,
    session: meta,
    synopsis,
    chapters,
    redactions,
    redactionMode: policy.redact,
    share: policy.share,
    view: viewFor(profileFor(opts.mode, opts.audience)),
    stats: parsed.stats,
    generatedAt: new Date().toISOString(),
  };

  return {
    playback,
    imageBytes: shrunk.bytes,
    imagesUnprocessed: shrunk.unprocessed,
    imageLibraryError: shrunk.libraryError,
  };
}

export async function buildPlayback(opts: BuildOptions): Promise<BuildResult> {
  const parsed = await parseSession(opts.file);

  const terms = opts.termsFile ? loadTerms(opts.termsFile) : [];
  const redactor = new Redactor({
    mode: opts.redactMode,
    terms,
    projectPath: parsed.meta.project,
  });

  // Teach the redactor the session's secrets before anything is rendered,
  // so a key caught in one command is also removed from prose about it.
  learnSecrets(parsed, redactor);

  return buildPlaybackFrom(parsed, { ...opts, redactor });
}
