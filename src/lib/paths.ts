// Package asset resolution. Assets (system prompts, commitlint config) ship
// with the package and must resolve regardless of cwd or install layout:
//   - dev:  scripts/lib/paths.ts -> repo root is ../../.. of this file
//   - dist: dist/lib/paths.js   -> package root is ../../.. of this file
// Both layouts have the package root three levels above `lib/`, so one
// relative walk works for source and build. `packageRoot` is computed from
// `import.meta.url`, never from argv/cwd.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CodedError } from './git.ts';

// packageRoot: directory holding package.json (repo root in dev, package root
// when installed). `lib/` sits directly below `scripts/` (dev) or `dist/` (dist),
// both one level under the package root.
export function packageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url)); // .../<root>/(scripts|dist)/lib
  return resolve(here, '..', '..');
}

// assetPath: resolve a package-relative asset, failing fast when missing.
export function assetPath(rel: string): string {
  const p = resolve(packageRoot(), rel);
  if (!existsSync(p)) throw new CodedError(`package asset missing: ${rel} (resolved ${p})`);
  return p;
}

// assetText: read a package asset as utf8.
export function assetText(rel: string): string {
  return readFileSync(assetPath(rel), 'utf8');
}
