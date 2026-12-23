// Lint-gate integration: COMMIT_LINT_NO_GITMOJI disables only gitmoji-shape.
// Skipped when @commitlint/cli cannot be fetched (no network).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

import { filterLintErrors } from './lint.ts';

function commitlint(msg: string, env: Record<string, string> = {}) {
  return spawnSync(
    'npx',
    ['-y', '@commitlint/cli@21', '--config', 'src/commitlint.config.ts'],
    { input: `${msg}\n`, encoding: 'utf8', env: { ...process.env, ...env }, cwd: process.cwd() },
  );
}

const available = spawnSync('npx', ['-y', '@commitlint/cli@21', '--version']).status === 0;

// The input echo, the `found N problems` summary, and the help line are
// commitlint boilerplate; only the rule violations survive the filter.
test('filterLintErrors drops boilerplate and keeps the rule violations', () => {
  const raw = [
    '⧗   --- input ---',
    'feat add thing',
    '✖   subject may not be empty [subject-empty]',
    '✖   type may not be empty [type-empty]',
    '',
    '✖   found 2 problems, 0 warnings',
    'ⓘ   Get help: https://github.com/conventional-changelog/commitlint/',
  ].join('\n');
  const errors = filterLintErrors(raw);
  assert.equal(errors, [
    '✖   subject may not be empty [subject-empty]',
    '✖   type may not be empty [type-empty]',
  ].join('\n'));
});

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

test('breaking-requires-footer rejects ! without a footer', { skip: !available }, () => {
  const r = commitlint('refactor(x)!: :boom: drop y\n\nbody text');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /breaking-requires-footer/);
});

test('breaking-requires-footer accepts ! with a footer', { skip: !available }, () => {
  const r = commitlint('refactor(x)!: :boom: drop y\n\nbody text\n\nBREAKING CHANGE: drops y');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('breaking-requires-footer ignores a body bullet', { skip: !available }, () => {
  const r = commitlint('refactor(x)!: :boom: drop y\n\n- Breaking: drops y');
  assert.notEqual(r.status, 0);
});

test('subject-capital rejects a lowercase first word', { skip: !available }, () => {
  const r = commitlint('feat(x): :sparkles: add y');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /subject-capital/);
});

test('subject-capital accepts a capitalized first word', { skip: !available }, () => {
  const r = commitlint('feat(x): :sparkles: Add y');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
