// Unit tests: pure modules (no git, no io).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { stripFences } from './generate.ts';
import { parseDecision, validateDecision, planFromDecision, parsePlan } from './split.ts';
import { repairLoop } from './generate.ts';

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
  if (d.ok) assert.ok(validateDecision(d.decision, ['a']).length > 0);
});

test('validateDecision rejects a missing file', () => {
  const d = parseDecision('{"atomic":false,"groups":[{"files":["a"]}]}');
  assert.equal(d.ok, true);
  if (d.ok) assert.match(validateDecision(d.decision, ['a', 'b']).join(), /missing file: b/);
});

test('validateDecision rejects a duplicate file', () => {
  const raw = '{"atomic":false,"groups":[{"files":["a","b"]},{"files":["b","c"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(validateDecision(d.decision, ['a', 'b', 'c']).join(), /duplicate file/);
});

test('validateDecision rejects an unknown file', () => {
  const raw = '{"atomic":false,"groups":[{"files":["a","z"]},{"files":["b"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(validateDecision(d.decision, ['a', 'b']).join(), /unknown file/);
});

test('validateDecision rejects an empty group', () => {
  const raw = '{"atomic":false,"groups":[{"files":[]},{"files":["a"]}]}';
  const d = parseDecision(raw);
  if (d.ok) assert.match(validateDecision(d.decision, ['a']).join(), /group 0 is empty/);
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
  assert.throws(() => parsePlan('{"atomic":false,"groups":[{"files":["a"]}]}', ['a', 'b']));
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
