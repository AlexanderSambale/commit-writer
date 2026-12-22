// Split-decision planning: parse + validate the model's partition, and build
// the per-commit file groups. Pure (no git, no io) so it is unit-testable.

import { CodedError } from './git.ts';
import type { Change } from './git.ts';

export interface SplitGroup {
  files: string[];
}

export interface SplitDecision {
  atomic: boolean;
  groups: SplitGroup[];
}

export interface PartitionPlan {
  groups: string[][]; // >= 1 group; 1 group = kept atomic
  kept: boolean; // single group covering every changed path
}

// SplitUnit: the indivisible atom of a partition. A plain path, or a rename /
// copy pair (both sides must land in the same group).
export interface SplitUnit {
  paths: string[]; // 1 path, or [oldPath, path] for a rename/copy
  label: string; // 'a.ts' | 'old.ts -> new.ts'
}

// Bucket: extension-derived default bucket, used to pre-seed the model's
// grouping and to reject docs (or any single-bucket mix) spread over groups.
export type Bucket = 'md' | 'other';

type Parsed = { ok: true; decision: SplitDecision } | { ok: false; errors: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// unitsFromChanges: name-status rows -> partition units (renames stay paired).
export function unitsFromChanges(changes: Change[]): SplitUnit[] {
  return changes.map((c) => (c.oldPath
    ? { paths: [c.oldPath, c.path], label: `${c.oldPath} -> ${c.path}` }
    : { paths: [c.path], label: c.path }));
}

// bucketOf: the extension bucket of a path. Markdown is its own bucket.
export function bucketOf(path: string): Bucket {
  return /\.md$/i.test(path) ? 'md' : 'other';
}

// bucketsOf: distinct buckets covered by a unit (both sides of a rename count).
export function bucketsOf(unit: SplitUnit): Bucket[] {
  return [...new Set(unit.paths.map(bucketOf))];
}

// defaultGroups: deterministic grouping the model's answer is checked against;
// one group per bucket, in first-seen order.
export function defaultGroups(units: SplitUnit[]): SplitUnit[][] {
  const byBucket = new Map<Bucket, SplitUnit[]>();
  for (const u of units) {
    for (const b of bucketsOf(u)) {
      const list = byBucket.get(b) ?? [];
      if (!list.includes(u)) list.push(u);
      byBucket.set(b, list);
    }
  }
  return [...byBucket.values()];
}

// parseDecision: JSON -> {atomic, groups} with shape validation only.
export function parseDecision(raw: string): Parsed {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { ok: false, errors: `not valid JSON: ${(e as Error).message}` };
  }
  if (!isObject(data)) return { ok: false, errors: 'root must be a JSON object' };
  const atomic = data.atomic === true;
  if (data.atomic !== undefined && typeof data.atomic !== 'boolean') {
    return { ok: false, errors: '"atomic" must be a boolean' };
  }
  const rawGroups = data.groups === undefined ? [] : data.groups;
  if (!Array.isArray(rawGroups)) return { ok: false, errors: '"groups" must be an array' };
  const groups: SplitGroup[] = [];
  for (const [i, g] of rawGroups.entries()) {
    if (!isObject(g) || !Array.isArray(g.files)) {
      return { ok: false, errors: `group ${i} must be {"files": string[]}` };
    }
    if (!g.files.every((f) => typeof f === 'string')) {
      return { ok: false, errors: `group ${i} files must be strings` };
    }
    groups.push({ files: g.files as string[] });
  }
  return { ok: true, decision: { atomic, groups } };
}

// unitFor: the unit containing `path`, or undefined when the path is unknown.
function unitFor(units: SplitUnit[], path: string): SplitUnit | undefined {
  return units.find((u) => u.paths.includes(path));
}

// groupUnits: map a group's file list onto units; names either side of a
// rename. A rename split across groups is reported here.
function groupUnits(units: SplitUnit[], files: string[]): SplitUnit[] {
  const out: SplitUnit[] = [];
  for (const f of files) {
    const u = unitFor(units, f);
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

// validateDecision: shape + exact-once coverage of the commit's units, and no
// unit (rename pair) torn across groups.
export function validateDecision(decision: SplitDecision, units: SplitUnit[]): string[] {
  const errors: string[] = [];
  if (decision.atomic) {
    if (decision.groups.length > 0) errors.push('atomic=true must not carry groups');
    return errors;
  }
  if (decision.groups.length === 0) return ['atomic=false requires at least one group'];
  const seen = new Set<string>();
  for (const [i, g] of decision.groups.entries()) {
    if (g.files.length === 0) errors.push(`group ${i} is empty`);
    const covered = groupUnits(units, g.files);
    for (const u of covered) {
      if (seen.has(u.label)) errors.push(`duplicate file in group ${i}: ${u.label}`);
      seen.add(u.label);
    }
    errors.push(...pairErrors(units, g.files, covered, i));
  }
  for (const u of units) {
    if (!seen.has(u.label)) errors.push(`missing file: ${u.label}`);
  }
  return errors;
}

// pairErrors: a rename/copy named by one side only must pull its partner in.
function pairErrors(
  units: SplitUnit[],
  files: string[],
  covered: SplitUnit[],
  groupIndex: number,
): string[] {
  const out: string[] = [];
  for (const name of files) {
    const u = unitFor(units, name);
    if (!u || u.paths.length < 2) continue;
    if (covered.includes(u)) continue;
    out.push(`rename pair split across groups: ${u.label} (group ${groupIndex})`);
  }
  return out;
}

// planFromDecision: decision -> ordered groups; a single group is kept atomic.
export function planFromDecision(decision: SplitDecision): PartitionPlan {
  if (decision.atomic) return { groups: [], kept: true };
  if (decision.groups.length <= 1) {
    return { groups: [decision.groups[0]?.files ?? []], kept: true };
  }
  return { groups: decision.groups.map((g) => g.files), kept: false };
}

// parsePlan: parse + validate in one shot; throws CodedError with the reasons.
export function parsePlan(raw: string, units: SplitUnit[]): PartitionPlan {
  const parsed = parseDecision(raw);
  if (!parsed.ok) throw new CodedError(parsed.errors);
  const errors = validateDecision(parsed.decision, units);
  if (errors.length) throw new CodedError(errors.join('\n'));
  return planFromDecision(parsed.decision);
}
