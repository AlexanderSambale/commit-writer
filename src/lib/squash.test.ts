// Unit tests: squash plan parse + validation (pure, no git, no io).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePlan, parsePlanStrict, renamesOf, validatePlan } from './squash.ts';
import type { CommitInfo } from './squash.ts';
import type { Change } from './git.ts';

const SHA = (n: number): string => String(n).repeat(40);

// info: input commit with the given changes.
const info = (n: number, changes: Change[] = []): CommitInfo => ({
  sha: SHA(n), message: `commit ${n}`, changes,
});

const input = [info(1), info(2), info(3)];

const plan = (raw: string) => JSON.parse(raw) as { commits: string[][] };

test('parsePlan accepts a valid plan', () => {
  const p = parsePlan(`{"commits":[["${SHA(1)}","${SHA(2)}"],["${SHA(3)}"]]}`);
  assert.deepEqual(p.commits, [[SHA(1), SHA(2)], [SHA(3)]]);
});

test('parsePlan strips ```json fences', () => {
  const p = parsePlan(`\`\`\`json\n{"commits":[["${SHA(1)}"]]}\n\`\`\``);
  assert.deepEqual(p.commits, [[SHA(1)]]);
});

test('parsePlan throws on malformed JSON', () => {
  assert.throws(() => parsePlan('not json'), /not valid JSON/);
});

test('parsePlan throws when commits is not an array', () => {
  assert.throws(() => parsePlan('{"groups":[["a"]]}'), /commits/);
});

test('parsePlanStrict rejects non-string entries', () => {
  const r = parsePlanStrict('{"commits":[[42]]}');
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.errors, /array of SHA strings/);
});

test('validatePlan accepts an exact-once reorder plan', () => {
  const p = plan(JSON.stringify({ commits: [[SHA(2)], [SHA(1), SHA(3)]] }));
  assert.deepEqual(validatePlan(p, input), []);
});

test('validatePlan rejects a missing SHA', () => {
  const p = plan(JSON.stringify({ commits: [[SHA(1)]] }));
  assert.match(validatePlan(p, input).join(), /missing SHA: 2222222/);
});

test('validatePlan rejects a duplicate SHA', () => {
  const p = plan(JSON.stringify({ commits: [[SHA(1), SHA(2)], [SHA(2), SHA(3)]] }));
  assert.match(validatePlan(p, input).join(), /duplicate SHA 2222222 \(groups 0, 1\)/);
});

test('validatePlan rejects an unknown SHA', () => {
  const p = plan(JSON.stringify({ commits: [[SHA(1), SHA(2), SHA(9)], [SHA(3)]] }));
  assert.match(validatePlan(p, input).join(), /unknown SHA in group 0/);
});

test('validatePlan rejects an empty group', () => {
  const p = plan(JSON.stringify({ commits: [[], [SHA(1), SHA(2), SHA(3)]] }));
  assert.match(validatePlan(p, input).join(), /group 0 is empty/);
});

test('validatePlan rejects a rename pair whose two paths land in different groups', () => {
  // the rename is one commit; a plan that puts its old path and new path in
  // different groups (because another commit re-touches one side) is torn.
  const commits = [
    info(1, [{ status: 'R100', oldPath: 'old.md', path: 'new.md' }]),
    info(2, [{ status: 'M', path: 'old.md' }]),
  ];
  const p = plan(JSON.stringify({ commits: [[SHA(1)], [SHA(2)]] }));
  assert.match(validatePlan(p, commits).join(), /rename pair split across groups: old\.md -> new\.md/);
});

test('validatePlan accepts a rename pair kept in one group', () => {
  const commits = [
    info(1, [{ status: 'R100', oldPath: 'old.md', path: 'new.md' }]),
    info(2, [{ status: 'M', path: 'code.ts' }]),
  ];
  const p = plan(JSON.stringify({ commits: [[SHA(1)], [SHA(2)]] }));
  assert.deepEqual(validatePlan(p, commits), []);
});

test('validatePlan accepts a rename pair merged into one group', () => {
  const commits = [
    info(1, [{ status: 'R100', oldPath: 'old.md', path: 'new.md' }]),
    info(2, [{ status: 'M', path: 'old.md' }]),
  ];
  const p = plan(JSON.stringify({ commits: [[SHA(1), SHA(2)]] }));
  assert.deepEqual(validatePlan(p, commits), []);
});

test('renamesOf collects rename pairs from the range', () => {
  const commits = [
    info(1, [{ status: 'R100', oldPath: 'a.md', path: 'b.md' }, { status: 'M', path: 'c.ts' }]),
    info(2, [{ status: 'R050', oldPath: 'x.ts', path: 'y.ts' }]),
  ];
  assert.deepEqual(renamesOf(commits), [
    { oldPath: 'a.md', path: 'b.md' },
    { oldPath: 'x.ts', path: 'y.ts' },
  ]);
});
