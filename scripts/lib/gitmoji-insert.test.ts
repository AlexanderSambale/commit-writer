// Unit tests for the gitmoji scorer: path + message clues, threshold,
// existing-code reuse, revert/breaking overrides, and the -v scoreboard.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GITMOJI_THRESHOLD, addMissingColon, explainGitmoji, insertGitmoji, pickGitmoji,
} from '../gitmoji-insert.ts';

test('addMissingColon inserts the colon a colonless header is missing', () => {
  assert.equal(addMissingColon('feat add thing'), 'feat: add thing');
  assert.equal(addMissingColon('feat(auth) add login'), 'feat(auth): add login');
  assert.equal(addMissingColon('feat(auth)! add login'), 'feat(auth)!: add login');
});

test('addMissingColon leaves a well-formed header, body, and prose alone', () => {
  assert.equal(addMissingColon('feat(auth): add login'), 'feat(auth): add login');
  assert.equal(addMissingColon('feat add thing\n\nbody'), 'feat: add thing\n\nbody');
  assert.equal(addMissingColon('not a header at all'), 'not a header at all');
  assert.equal(addMissingColon('wip'), 'wip');
});

test('insertGitmoji repairs a colonless header before placing the gitmoji', () => {
  assert.equal(insertGitmoji('feat add thing', ['src/a.ts']), 'feat: :sparkles: add thing');
});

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
  const files = ['scripts/gen.ts', 'docs/x.md', 'scripts/a.test.ts'];
  const c = explainGitmoji('feat', false, files, 'docs: describe the script');
  assert.equal(c.reason, 'scored');
  assert.deepEqual(c.candidates.map((x) => x.code), ['memo', 'white_check_mark', 'hammer']);
  assert.deepEqual(c.candidates.map((x) => x.score), [11, 7, 7]);
});

test('explainGitmoji reports 3 candidates even when only one clears the threshold', () => {
  const c = explainGitmoji('feat', false, ['code.test.ts', 'README.md'], 'feat(script): add the code');
  assert.equal(c.candidates.length, 3);
  assert.deepEqual(c.candidates.map((x) => [x.code, x.score]), [
    ['white_check_mark', 7], ['memo', 6], ['hammer', 4],
  ]);
});

test('explainGitmoji pads the scoreboard with unscored candidates at score 0', () => {
  const c = explainGitmoji('fix', false, ['src/a.ts'], 'fix: add thing');
  assert.equal(c.code, 'bug');
  assert.equal(c.candidates.length, 3, 'board is padded when fewer codes scored');
  assert.ok(c.candidates.slice(1).every((x) => x.score === 0), 'padding scores 0');
  assert.equal(new Set(c.candidates.map((x) => x.code)).size, 3, 'no duplicate codes');
});

test('explainGitmoji reports overrides and defaults', () => {
  const revert = explainGitmoji('revert', false, ['scripts/a.ts'], 'revert: x');
  assert.equal(revert.code, 'rewind');
  assert.equal(revert.reason, 'override');
  const plain = explainGitmoji('feat', false, ['src/a.ts'], 'feat: add thing');
  assert.equal(plain.code, 'sparkles');
  assert.equal(plain.reason, 'default');
  assert.equal(plain.candidates.length, 3, 'board is padded with unscored codes');
  assert.equal(plain.candidates[0].code, 'sparkles', 'default is named first');
  assert.ok(plain.candidates.every((x) => x.score === 0));
  // a sub-threshold score is still reported, so the near-miss is visible
  const weak = explainGitmoji('feat', false, ['scripts/a.ts'], 'feat: add thing');
  assert.equal(weak.reason, 'default', 'sub-threshold score does not win');
  assert.equal(weak.candidates[0].code, 'sparkles', 'chosen default is first');
  assert.deepEqual(weak.candidates[1], { code: 'hammer', score: 3 });
  assert.equal(weak.candidates.length, 3, 'board always carries 3 candidates');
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
