// Where the state tree lives: `REEVES_REGISTRY` when a process overrides it (a test, a container, a
// second workspace), `~/.reeves` otherwise.
//
// It gets its own module for one concrete reason: the flow store needs the path but must not import
// the run registry, because the registry imports the flow store to delete a flow when a run's history
// record is deleted (§3.3). Keeping the path here breaks that cycle instead of relying on ESM
// initialisation order.

import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export function stateRoot(): string {
  return process.env.REEVES_REGISTRY || join(homedir(), '.reeves')
}

// Short, stable tag for one state root. Session names carry it so that a sweep run by one registry
// (a second workspace, a test sandbox) can tell its own tmux sessions from another registry's.
// Computed on every call, never cached: callers and tests may change REEVES_REGISTRY at runtime.
//
// Symlinked spellings of one directory (e.g. macOS /tmp vs /private/tmp) still get different tags.
// That is fail-safe: the registry then simply never reaps those sessions, it cannot kill another
// registry's. Deliberately no realpath, so the tag never depends on the filesystem layout.
export function registryTag(root: string = stateRoot()): string {
  let resolved = resolve(root)
  // Windows paths are case-insensitive, so drive-letter case must not change the tag.
  if (process.platform === 'win32') resolved = resolved.toLowerCase()
  return createHash('sha256').update(resolved).digest('hex').slice(0, 8)
}
