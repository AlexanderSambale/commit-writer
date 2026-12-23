// Entrypoint detection: an imported module must not run its CLI, and a module
// reached through an extensionless npm bin symlink must still be detected.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isMain } from './is-main.ts';

const IS_MAIN_URL = new URL('./is-main.ts', import.meta.url).href;

test('isMain is false when this module is imported, not executed', () => {
  // Running the test file: argv[1] is the test runner, not is-main.ts.
  assert.equal(isMain(IS_MAIN_URL), false);
});

test('isMain detects an extensionless symlinked bin entrypoint', () => {
  const dir = mkdtempSync(join(tmpdir(), 'is-main-'));
  try {
    const real = join(dir, 'target.js');
    writeFileSync(real, `import { isMain } from ${JSON.stringify(IS_MAIN_URL)};
process.stdout.write(String(isMain(import.meta.url)));\n`);
    const bin = join(dir, 'my-bin'); // no extension, like node_modules/.bin/*
    symlinkSync(real, bin);
    const r = spawnSync('node', [bin], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'true');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isMain returns false when argv has no entrypoint', () => {
  const saved = process.argv[1];
  const r = (() => {
    try {
      // Simulate `node --eval`, where argv[1] is absent.
      const argv = process.argv;
      // @ts-expect-error: intentionally shape argv for the check
      process.argv = argv.slice(0, 1);
      return fileURLToPath(IS_MAIN_URL) ? isMain(IS_MAIN_URL) : true;
    } finally {
      process.argv[1] = saved;
    }
  })();
  assert.equal(r, false);
});
