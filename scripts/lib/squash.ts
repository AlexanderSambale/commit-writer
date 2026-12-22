// Squash-plan parsing + validation. Pure (no git, no io) so it is unit-testable.
//
// A plan is an ordered list of groups, each a list of input SHAs. Every input
// SHA appears exactly once; a group of >= 2 SHAs becomes one commit, a
// singleton stays verbatim. Rename pairs (`-M` name-status) must not be torn
// across groups.

import { CodedError } from './git.ts';
import type { Change } from './git.ts';
import { stripFences } from './generate.ts';

export interface SquashPlan {
  commits: string[][]; // ordered groups of input SHAs
}

export interface CommitInfo {
  sha: string;
  message: string;
  changes: Change[];
}

// RenamePair: a rename/copy row from `-M` name-status; both paths must land in
// the same group.
export interface RenamePair {
  oldPath: string;
  path: string;
}

interface Parsed {
  ok: true;
  plan: SquashPlan;
}

type PlanParse = Parsed | { ok: false; errors: string };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// parsePlanStrict: JSON -> plan, shape only (no coverage checks). Never throws.
export function parsePlanStrict(raw: string): PlanParse {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return { ok: false, errors: `not valid JSON: ${(e as Error).message}` };
  }
  if (!isObject(data) || !Array.isArray(data.commits)) {
    return { ok: false, errors: 'root must be {"commits": string[][]}' };
  }
  const commits: string[][] = [];
  for (const g of data.commits) {
    if (!Array.isArray(g) || !g.every((s) => typeof s === 'string')) {
      return { ok: false, errors: 'every group must be an array of SHA strings' };
    }
    commits.push(g);
  }
  return { ok: true, plan: { commits } };
}

// parsePlan: strip fences, parse; throws CodedError when the JSON is malformed.
export function parsePlan(raw: string): SquashPlan {
  const parsed = parsePlanStrict(stripFences(raw));
  if (!parsed.ok) throw new CodedError(parsed.errors);
  return parsed.plan;
}

// renamesOf: rename/copy rows paired from the range's change lists.
export function renamesOf(input: CommitInfo[]): RenamePair[] {
  const out: RenamePair[] = [];
  for (const c of input) {
    for (const ch of c.changes) {
      if (ch.oldPath) out.push({ oldPath: ch.oldPath, path: ch.path });
    }
  }
  return out;
}

// resolveSha: map a group entry to an input SHA. Exact full SHA, or an
// unambiguous prefix of >= 4 chars; '' when unknown or ambiguous.
function resolveSha(entry: string, shas: string[]): string {
  if (shas.includes(entry)) return entry;
  if (entry.length < 4) return '';
  const hits = shas.filter((s) => s.startsWith(entry));
  return hits.length === 1 ? hits[0] : '';
}

interface Coverage {
  owner: Map<string, number>; // sha -> group index
  errors: string[];
}

// collect: walk the groups, recording each SHA's owning group; returns the
// empty / unknown / duplicate errors found on the way.
function collect(plan: SquashPlan, shas: string[]): Coverage {
  const owner = new Map<string, number>();
  const errors: string[] = [];
  for (const [i, g] of plan.commits.entries()) {
    if (g.length === 0) {
      errors.push(`group ${i} is empty`);
      continue;
    }
    errors.push(...collectGroup(g, i, shas, owner));
  }
  return { owner, errors };
}

function collectGroup(
  group: string[],
  i: number,
  shas: string[],
  owner: Map<string, number>,
): string[] {
  const errors: string[] = [];
  for (const entry of group) {
    const sha = resolveSha(entry, shas);
    if (!sha) { errors.push(`unknown SHA in group ${i}: ${entry}`); continue; }
    const prev = owner.get(sha);
    if (prev === undefined) owner.set(sha, i);
    else errors.push(`duplicate SHA ${sha.slice(0, 7)} (groups ${prev}, ${i})`);
  }
  return errors;
}

// pairOwners: rename pair -> the set of input SHAs whose change list touches
// either side of it.
function pairOwners(input: CommitInfo[]): Array<{ pair: RenamePair; shas: string[] }> {
  const out: Array<{ pair: RenamePair; shas: string[] }> = [];
  for (const c of input) {
    for (const ch of c.changes) {
      if (!ch.oldPath) continue;
      const pair = { oldPath: ch.oldPath, path: ch.path };
      const hit = out.find((o) => o.pair.oldPath === pair.oldPath && o.pair.path === pair.path);
      if (hit) hit.shas.push(c.sha);
      else out.push({ pair, shas: [c.sha] });
    }
  }
  return out;
}

// tornPairs: rename pairs whose touching SHAs land in more than one group.
function tornPairs(
  input: CommitInfo[],
  owner: Map<string, number>,
): string[] {
  const errors: string[] = [];
  for (const { pair, shas } of pairOwners(input)) {
    const groups = new Set(shas.map((s) => owner.get(s)).filter((i): i is number => i !== undefined));
    if (groups.size > 1) {
      errors.push(`rename pair split across groups: ${pair.oldPath} -> ${pair.path} `
        + `(groups ${[...groups].sort((a, b) => a - b).join(', ')})`);
    }
  }
  return errors;
}

// validatePlan: exact-once coverage of input SHAs, no empty groups, no unknown
// SHAs, rename pairs not torn across groups. Empty list = valid.
export function validatePlan(plan: SquashPlan, input: CommitInfo[]): string[] {
  const shas = input.map((c) => c.sha);
  const { owner, errors } = collect(plan, shas);
  for (const sha of shas) {
    if (!owner.has(sha)) errors.push(`missing SHA: ${sha.slice(0, 7)}`);
  }
  errors.push(...tornPairs(input, owner));
  return errors;
}
