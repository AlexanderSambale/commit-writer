// Canonical "is this module the process entrypoint?" check.
//
// `process.argv[1]?.endsWith('foo.js')` is not enough: npm installs each bin
// as a symlink whose name has no extension (`node_modules/.bin/commit-writer`),
// and argv[1] keeps the symlink path, not the real file. Comparing realpaths of
// argv[1] and this module handles direct runs, symlinked bins, and imports
// (an imported module's url never matches argv[1], so its CLI stays inert).

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// isMain: true when the module at `moduleUrl` is the running entrypoint.
export function isMain(moduleUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    // argv[1] may not exist on disk (e.g. `node --eval`); not our entrypoint.
    return false;
  }
}
