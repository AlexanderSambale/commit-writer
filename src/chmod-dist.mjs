// Post-build: make emitted CLI entries executable. tsc preserves the shebang
// but not the file mode, and npm's bin shims need the +x bit.
import { chmodSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const BINS = [
  'commit-writer', 'commit-splitter', 'commit-squash',
  'commit-rebase', 'branch-cleanup', 'gitmoji-insert',
];

for (const name of BINS) {
  const p = resolve(ROOT, 'dist', `${name}.js`);
  if (!existsSync(p)) {
    console.error(`chmod-dist: missing ${p}`);
    process.exitCode = 1;
    continue;
  }
  chmodSync(p, 0o755);
}
