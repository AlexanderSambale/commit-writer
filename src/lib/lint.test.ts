// Unit tests for the linter's message repair: the transform the writer hands
// over, plus the "what was linted is what was emitted" handoff contract.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { lintMessage, repairHeader } from './lint.ts';

test('repairHeader inserts the colon a colonless header is missing', () => {
  assert.equal(repairHeader('feat add thing'), 'feat: add thing');
  assert.equal(repairHeader('feat(auth) add login'), 'feat(auth): add login');
  assert.equal(repairHeader('feat(auth)! add login'), 'feat(auth)!: add login');
});

test('repairHeader leaves a well-formed header, body, and prose alone', () => {
  assert.equal(repairHeader('feat(auth): add login'), 'feat(auth): add login');
  assert.equal(repairHeader('feat add thing\n\nbody'), 'feat: add thing\n\nbody');
  assert.equal(repairHeader('not a header at all'), 'not a header at all');
  assert.equal(repairHeader('wip'), 'wip');
});

test('repairHeader capitalizes the subject first word', () => {
  assert.equal(repairHeader('feat: add login'), 'feat: :add login');
  assert.equal(repairHeader('feat(auth): add login'), 'feat(auth): Add login');
  assert.equal(repairHeader('feat(auth)!: add login'), 'feat(auth)!: Add login');
});

test('repairHeader skips a leading gitmoji code when capitalizing', () => {
  assert.equal(repairHeader('feat(auth): :sparkles: add login'), 'feat(auth): :sparkles: Add login');
});

test('repairHeader leaves an already-capitalized subject alone', () => {
  assert.equal(repairHeader('feat(auth): Add login'), 'feat(auth): Add login');
  assert.equal(repairHeader('feat(auth): 2fa login'), 'feat(auth): 2fa login');
  assert.equal(repairHeader('feat(auth): :sparkles: Add login'), 'feat(auth): :sparkles: Add login');
});

test('lintMessage emits the repaired text it linted', () => {
  let emitted = '';
  lintMessage('feat add thing', { gitmoji: false }, (candidate) => { emitted = candidate; });
  assert.equal(emitted, 'feat: add thing');
});
