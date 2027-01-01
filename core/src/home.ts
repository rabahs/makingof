/**
 * Where makingof keeps what it makes and what it archives. Its own module so
 * discovery and the library can both reach it without importing each other.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function libraryHome(): string {
  const env = process.env.MAKINGOF_HOME ?? process.env.AIEXPLAINER_HOME;
  if (env) return env;
  // Renamed from aiexplainer. A library made under the old
  // name stays where it is and keeps being used; nothing is moved.
  const home = join(homedir(), '.makingof');
  const old = join(homedir(), '.aiexplainer');
  return !existsSync(home) && existsSync(old) ? old : home;
}

/** Transcripts copied out of Claude Code's folder, so they outlive its cleanup. */
export function archiveRoot(): string {
  return join(libraryHome(), 'archive');
}
