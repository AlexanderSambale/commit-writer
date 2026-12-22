// Split-decision planning: parse + validate the model's partition, and build
// the per-commit file groups. Pure (no git, no io) so it is unit-testable.

import { CodedError } from './git.ts';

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

type Parsed = { ok: true; decision: SplitDecision } | { ok: false; errors: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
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

// validateDecision: shape + exact-once coverage of the commit's changed files.
export function validateDecision(decision: SplitDecision, changed: string[]): string[] {
  const errors: string[] = [];
  if (decision.atomic) {
    if (decision.groups.length > 0) {
      errors.push('atomic=true must not carry groups');
    }
    return errors;
  }
  if (decision.groups.length === 0) {
    return ['atomic=false requires at least one group'];
  }
  const seen = new Set<string>();
  for (const [i, g] of decision.groups.entries()) {
    if (g.files.length === 0) errors.push(`group ${i} is empty`);
    for (const f of g.files) {
      if (!changed.includes(f)) errors.push(`unknown file in group ${i}: ${f}`);
      if (seen.has(f)) errors.push(`duplicate file in group ${i}: ${f}`);
      seen.add(f);
    }
  }
  for (const f of changed) {
    if (!seen.has(f)) errors.push(`missing file: ${f}`);
  }
  return errors;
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
export function parsePlan(raw: string, changed: string[]): PartitionPlan {
  const parsed = parseDecision(raw);
  if (!parsed.ok) throw new CodedError(parsed.errors);
  const errors = validateDecision(parsed.decision, changed);
  if (errors.length) throw new CodedError(errors.join('\n'));
  return planFromDecision(parsed.decision);
}
