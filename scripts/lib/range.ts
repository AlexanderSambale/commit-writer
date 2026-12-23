// Inclusive range resolution for the commit scripts.
//
// Rules (0002 Q9/Q19):
//   - two args:   START^..END   (START inclusive, END inclusive)
//   - one arg:    SHA^..HEAD    (single hash means "SHA through HEAD")
//   - root START: parentless base (first commit in the range has no parent)
//   - merge commit anywhere in the selected commits -> refused
//   - explicit {from, to} for in-process callers (root-aware handoff)

import { CodedError, isMerge, parentOf, revParse, git, gitRaw } from './git.ts';

export interface RangeCommit {
  sha: string;
  parent: string; // '' for a root commit
}

export interface Range {
  sha: string; // end commit sha
  parentRows: RangeCommit[]; // oldest first
}

export interface ExactRange {
  from?: string; // exclusive lower bound; undefined = parentless base
  to: string; // inclusive upper bound
}

function isAncestor(ancestor: string, descendant: string): boolean {
  return gitRaw(['merge-base', '--is-ancestor', ancestor, descendant]).status === 0;
}

function assertLinear(commits: string[]): void {
  for (const c of commits) {
    if (isMerge(c)) throw new CodedError(`linear history required: merge commit ${c} in range`);
  }
}

function rowsFor(revListArgs: string[]): RangeCommit[] {
  const commits = git(['rev-list', '--reverse', ...revListArgs]).split('\n').filter(Boolean);
  if (commits.length === 0) throw new CodedError('range is empty');
  assertLinear(commits);
  return commits.map((sha) => ({ sha, parent: parentOf(sha) }));
}

// resolveExact: resolve an explicit {from,to} range (from omitted = rootless base).
export function resolveExact(range: ExactRange): Range {
  const endSha = revParse(range.to);
  if (!range.from) {
    const rows = rowsFor([endSha]);
    if (rows[0].parent !== '') throw new CodedError('internal error: expected root commit');
    return { sha: endSha, parentRows: rows };
  }
  const fromSha = revParse(range.from);
  if (!isAncestor(fromSha, endSha)) throw new CodedError('START is not an ancestor of END');
  const rows = rowsFor([`${fromSha}..${endSha}`]);
  if (rows[0].parent !== fromSha) throw new CodedError('internal error: range not contiguous');
  return { sha: endSha, parentRows: rows };
}

// resolveRange: CLI contract — two args inclusive, one arg = SHA^..HEAD.
export function resolveRange(start: string, end?: string): Range {
  const endArg = end || 'HEAD';
  const startSha = revParse(start);
  const endSha = revParse(endArg);
  const parent = parentOf(startSha);
  if (!isAncestor(startSha, endSha)) throw new CodedError('START is not an ancestor of END');
  if (!parent) return resolveExact({ to: endSha });
  return resolveExact({ from: parent, to: endSha });
}

// rangeFromFirstLast: wrapper handoff — first..last inclusive, root-aware.
export function rangeFromFirstLast(first: string, last: string): Range {
  return resolveExact({ from: parentOf(first) || undefined, to: last });
}

// baseOf: commit the rebuilt chain hangs off ('' when range starts at a root).
export function baseOf(range: Range): string {
  return range.parentRows[0]?.parent ?? '';
}

// suffixOf: commits after END up to the tip of the branch the range came from.
// Empty when END is already the tip. Used by the wrapper to re-attach the tail
// that the range rewrite does not cover.
export function suffixOf(range: Range, tip: string): RangeCommit[] {
  if (revParse(tip) === revParse(range.sha)) return [];
  if (!isAncestor(range.sha, tip)) throw new CodedError('END is not an ancestor of the tip');
  return rowsFor([`${range.sha}..${revParse(tip)}`]);
}
