// Unit tests: pure modules (no git, no io).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { stripFences } from './generate.ts';
import {
  bucketOf, bucketsOf, defaultGroups, parseDecision, parsePlan, planFromDecision,
  unitsFromChanges, validateDecision,
} from './split.ts';
import type { Change } from './git.ts';
import type { SplitUnit } from './split.ts';
import { repairLoop } from './generate.ts';

// units: the default unit shape for plain paths.
const units = (...paths: string[]): SplitUnit[] => paths.map((p) => ({ paths: [p], label: p }));

// renameUnit: the unit shape of a rename row.
const renameUnit = (from: string, to: string): SplitUnit =>
  ({ paths: [from, to], label: `${from} -> ${to}` });

test('stripFences removes a ```json fence', () => {
  assert.equal(stripFences('```json\n{"atomic":true}\n```').trim(), '{"atomic":true}');
});

test('stripFences leaves plain text alone', () => {
  assert.equal(stripFences('feat: x'), 'feat: x');
});

test('parseDecision accepts an atomic answer', () => {
  const d = parseDecision('{"atomic":true}');
  assert.equal(d.ok, true);
  if (d.ok) assert.deepEqual(d.decision, { atomic: true, groups: [] });
});

test('parseDecision rejects non-JSON', () => {
  const d = parseDecision('not json');
  assert.equal(d.ok, false);
});

test('parseDecision rejects groups on atomic=true', () => {
  const raw = '{"atomic":true,"groups":[{"files":["a"]}]}';
  const d = parseDecision(raw);
  assert.equal(d.ok, true);
  if (d.ok) assert.ok(validateDecision(d.decision, units('a')).length > 0);
});

test('validateDecision rejects a missing file', () => {
  const d = parseDecision('{"atomic":false,"groups":[{"files":["a"]}]}');
  assert.equal(d.ok, true);
  if (d.ok) assert.match(validateDecision(d.decision, units('a', 'b')).join(), /missing file: b/);
});

test('validateDecision rejects a duplicate file', () => {
  const raw = '{"atomic":false,"groups":[{"files":["a","b"]},{"files":["b","c"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(validateDecision(d.decision, units('a', 'b', 'c')).join(), /duplicate file/);
});

test('validateDecision rejects an unknown file', () => {
  const raw = '{"atomic":false,"groups":[{"files":["a","z"]},{"files":["b"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(validateDecision(d.decision, units('a', 'b')).join(), /unknown file/);
});

test('validateDecision rejects an empty group', () => {
  const raw = '{"atomic":false,"groups":[{"files":[]},{"files":["a"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(validateDecision(d.decision, units('a')).join(), /group 0 is empty/);
});

test('validateDecision rejects a rename torn across two groups', () => {
  const raw = '{"atomic":false,"groups":[{"files":["old.ts"]},{"files":["new.ts"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(
    validateDecision(d.decision, [renameUnit('old.ts', 'new.ts')]).join(),
    /rename pair split across groups: old\.ts -> new\.ts/,
  );
});

test('validateDecision accepts a rename named by either side', () => {
  const raw = '{"atomic":false,"groups":[{"files":["new.ts"]},{"files":["code.ts"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.deepEqual(
    validateDecision(d.decision, [renameUnit('old.ts', 'new.ts'), ...units('code.ts')]),
    [],
  );
});

test('planFromDecision treats one group as kept', () => {
  const d = parseDecision('{"atomic":false,"groups":[{"files":["a","b"]}]}');
  assert.equal(d.ok, true);
  if (d.ok) assert.equal(planFromDecision(d.decision).kept, true);
});

test('planFromDecision keeps group order for a split', () => {
  const raw = '{"atomic":false,"groups":[{"files":["a"]},{"files":["b"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.deepEqual(planFromDecision(d.decision).groups, [['a'], ['b']]);
});

test('parsePlan throws on an invalid partition', () => {
  assert.throws(() => parsePlan('{"atomic":false,"groups":[{"files":["a"]}]}', units('a', 'b')));
});

test('planFromDecision expands a rename named by one side to both paths', () => {
  const raw = '{"atomic":false,"groups":[{"files":["code.ts"]},{"files":["old.ts"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.deepEqual(
    planFromDecision(d.decision, [renameUnit('old.ts', 'new.ts'), ...units('code.ts')]).groups,
    [['code.ts'], ['old.ts', 'new.ts']],
  );
});

test('unitsFromChanges pairs a rename into one unit', () => {
  const changes: Change[] = [
    { status: 'M', path: 'code.ts' },
    { status: 'R064', oldPath: 'old.md', path: 'new.md' },
  ];
  assert.deepEqual(unitsFromChanges(changes).map((u) => u.label),
    ['code.ts', 'old.md -> new.md']);
});

test('bucketOf isolates markdown files', () => {
  assert.equal(bucketOf('README.md'), 'md');
  assert.equal(bucketOf('docs/a.MD'), 'md');
  assert.equal(bucketOf('scripts/x.ts'), 'other');
});

test('bucketsOf a rename spanning buckets lists both', () => {
  assert.deepEqual(bucketsOf(renameUnit('prompts/commit-rewrite.md', 'commit-rewrite.txt')),
    ['md', 'other']);
});

test('defaultGroups splits markdown from the rest', () => {
  const u = [...units('code.ts'), ...units('README.md'), ...units('code.test.ts')];
  assert.deepEqual(defaultGroups(u).map((g) => g.map((x) => x.label)),
    [['code.ts', 'code.test.ts'], ['README.md']]);
});

test('repairLoop returns the first success without extra rounds', () => {
  let calls = 0;
  const value = repairLoop(() => {
    calls++;
    return { ok: true as const, value: 'x' };
  }, 3);
  assert.equal(value, 'x');
  assert.equal(calls, 1);
});

test('repairLoop feeds the previous error back and succeeds on round 2', () => {
  const seen: string[] = [];
  const value = repairLoop<string>(({ round, errors }) => {
    seen.push(errors);
    if (round === 1) return { ok: false, errors: 'bad', candidate: 'c1' };
    return { ok: true, value: `fixed:${errors}` };
  }, 3);
  assert.equal(value, 'fixed:bad');
  assert.deepEqual(seen, ['', 'bad']);
});

test('repairLoop throws after maxRounds', () => {
  assert.throws(() => repairLoop(() => ({ ok: false as const, errors: 'nope', candidate: 'c' }), 3));
});
