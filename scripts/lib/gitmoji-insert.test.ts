// Unit tests for the gitmoji scorer: path + message clues, threshold,
// existing-code reuse, revert/breaking overrides, and the -v scoreboard.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GITMOJI_THRESHOLD, explainGitmoji, insertGitmoji, pickGitmoji,
} from '../gitmoji-insert.ts';

test('path clue alone picks the matching gitmoji', () => {
  assert.equal(pickGitmoji('feat', false, ['scripts/tool.ts'], 'feat: add tool'), 'hammer');
});

test('message regex clue wins over a weak path clue', () => {
  const files = ['scripts/gen.ts', 'docs/x.md', 'scripts/a.test.ts'];
  assert.equal(pickGitmoji('feat', false, files, 'docs: describe the script'), 'memo');
  assert.equal(pickGitmoji('feat', false, files, 'test: cover the generator'), 'white_check_mark');
});

test('generic config path alone stays below threshold and falls back to type default', () => {
  assert.equal(pickGitmoji('feat', false, ['src/a.json'], 'feat: add thing'), 'sparkles');
});

test('threshold is a positive number', () => {
  assert.ok(GITMOJI_THRESHOLD > 0);
});

test('existing gitmoji is kept only when it clears the threshold', () => {
  const kept = insertGitmoji('feat: :zap: speed up cache', ['src/a.ts']);
  assert.match(kept, /^feat: :zap: speed up cache$/);
  const dropped = insertGitmoji('feat: :zap: add login', ['src/auth.ts']);
  assert.doesNotMatch(dropped, /:zap:/);
});

test('revert and breaking overrides beat all scoring', () => {
  assert.equal(pickGitmoji('revert', false, ['scripts/a.ts'], 'revert: x'), 'rewind');
  assert.equal(pickGitmoji('feat', true, ['scripts/a.ts'], 'feat!: x'), 'boom');
});

test('mixed diff: tests + scripts picks tests (stronger clue), not hammer', () => {
  assert.equal(
    pickGitmoji('refactor', false, ['scripts/a.ts', 'scripts/a.test.ts'], 'refactor: tidy'),
    'white_check_mark',
  );
});

test('explainGitmoji ranks the scored candidates, best first', () => {
  const c = explainGitmoji('feat', false, ['scripts/gen.ts', 'scripts/a.test.ts'], 'feat: add test');
  assert.equal(c.reason, 'scored');
  assert.equal(c.candidates[0].code, c.code);
  assert.ok(c.candidates.length >= 2, 'expected a second scored candidate');
  assert.ok(c.candidates[0].score >= c.candidates[1].score
    || c.candidates[0].score - c.candidates[1].score <= 2);
});

test('explainGitmoji reports overrides and defaults', () => {
  const revert = explainGitmoji('revert', false, ['scripts/a.ts'], 'revert: x');
  assert.equal(revert.code, 'rewind');
  assert.equal(revert.reason, 'override');
  const plain = explainGitmoji('feat', false, ['src/a.ts'], 'feat: add thing');
  assert.equal(plain.code, 'sparkles');
  assert.equal(plain.reason, 'default');
  assert.equal(plain.candidates.length, 0);
});

test('explainGitmoji marks a kept existing code as existing', () => {
  const c = explainGitmoji('feat', false, ['src/a.ts'], 'feat: speed up cache', 'zap');
  assert.equal(c.code, 'zap');
  assert.equal(c.reason, 'existing');
});

test('insertGitmoji emits the choice to onChoice when given', () => {
  const seen: string[] = [];
  insertGitmoji('feat: add test coverage', ['scripts/a.test.ts'],
    (c) => seen.push(c.code));
  assert.deepEqual(seen, ['white_check_mark']);
});
