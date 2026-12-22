// Lint-gate integration: COMMIT_LINT_NO_GITMOJI disables only gitmoji-shape.
// Skipped when @commitlint/cli cannot be fetched (no network).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function commitlint(msg: string, env: Record<string, string> = {}) {
  return spawnSync(
    'npx',
    ['-y', '@commitlint/cli@21', '--config', 'scripts/commitlint.config.ts'],
    { input: `${msg}\n`, encoding: 'utf8', env: { ...process.env, ...env }, cwd: process.cwd() },
  );
}

const available = spawnSync('npx', ['-y', '@commitlint/cli@21', '--version']).status === 0;

test('gitmoji-shape enforced by default', { skip: !available }, () => {
  const r = commitlint('feat(x): add y');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /gitmoji-shape/);
});

test('COMMIT_LINT_NO_GITMOJI=1 skips gitmoji-shape only', { skip: !available }, () => {
  const ok = commitlint('feat(x): add y', { COMMIT_LINT_NO_GITMOJI: '1' });
  assert.equal(ok.status, 0, ok.stderr);
  const bad = commitlint('bogus(x): add y', { COMMIT_LINT_NO_GITMOJI: '1' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /type-enum/);
});

test('full lint (gitmoji enforced) rejects a missing gitmoji', { skip: !available }, () => {
  const r = commitlint('feat(x): add y', { COMMIT_LINT_NO_GITMOJI: '' });
  assert.notEqual(r.status, 0);
});
