/**
 * What a build is allowed to put in its output.
 *
 * `--share` is not a formatting preference, it is a safety claim: that the
 * page can be handed to someone else. Two things have to hold for that, and
 * they used to be checked in the CLI's flag parser, which meant any other
 * caller could produce a "shareable" page that was nothing of the kind.
 *
 * The rule lives here, and `buildPlayback` applies it to its own inputs, so a
 * share build cannot be assembled wrongly in the first place.
 */

import type { RedactMode } from './redact.ts';

export type ImageMode = 'keep' | 'drop';

export interface OutputPolicy {
  redact: RedactMode;
  images: ImageMode;
  /** The output is meant to leave this machine. */
  share: boolean;
}

const REDACT_MODES: RedactMode[] = ['off', 'standard', 'strict'];

export function resolvePolicy(input: Partial<OutputPolicy> = {}): OutputPolicy {
  const redact = input.redact ?? 'standard';
  const share = input.share ?? false;
  let images = input.images ?? 'keep';

  if (!REDACT_MODES.includes(redact)) {
    throw new Error(`redact must be one of: ${REDACT_MODES.join(', ')}`);
  }
  if (images !== 'keep' && images !== 'drop') {
    throw new Error('images must be keep or drop');
  }

  if (share) {
    // Redaction off would defeat the point of sharing safely.
    if (redact === 'off') {
      throw new Error('--share cannot be combined with --redact off.');
    }
    // A secret visible in a captured window survives redaction entirely,
    // because an image cannot be scanned. Dropping them is the only honest
    // answer, so it is forced rather than advised.
    images = 'drop';
  }

  return { redact, images, share };
}
