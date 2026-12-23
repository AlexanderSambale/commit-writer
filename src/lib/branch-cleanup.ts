// Scratch-branch cleanup: find and delete split/squash/rewrite/rebase branches.
// Pure selection logic here; git side effects live in the entrypoint.

import { git, gitRaw } from './git.ts';

export const SCRATCH_PREFIXES = ['split/', 'squash/', 'rewrite/', 'rebase/'] as const;

export interface CleanupPlan {
  current: string;
  toDelete: string[];
  skipped: string[];
}

// isScratchBranch: branch name carries one of the produced-branch prefixes.
export function isScratchBranch(name: string): boolean {
  return SCRATCH_PREFIXES.some((p) => name.startsWith(p));
}

// selectBranchesToDelete: scratch branches minus the checked-out branch.
export function selectBranchesToDelete(all: string[], current: string): string[] {
  return all.filter((b) => isScratchBranch(b) && b !== current);
}

// currentBranch: short name of checked-out branch, '' when detached.
export function currentBranch(): string {
  const r = gitRaw(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return r.status === 0 ? r.stdout.trim() : '';
}

// localBranches: short names of every local branch.
export function localBranches(): string[] {
  return git(['for-each-ref', '--format=%(refname:short)', 'refs/heads'])
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

// planCleanup: read repo state and compute what would be deleted.
export function planCleanup(): CleanupPlan {
  const current = currentBranch();
  const all = localBranches();
  const toDelete = selectBranchesToDelete(all, current);
  const skipped = all.filter((b) => isScratchBranch(b) && b === current);
  return { current, toDelete, skipped };
}

// deleteBranch: force-delete a local branch regardless of merge state.
export function deleteBranch(name: string): void {
  git(['branch', '-D', name]);
}
