// Git-tree plumbing: write a tree for a group of files taken from an original
// commit on top of an arbitrary parent, via a throwaway index file.

import { CodedError, entryOf, run } from './git.ts';

export interface FileSubset {
  path: string;
  mode: string;
  sha: string;
  deleted: boolean;
}

// subsetEntries: blob entries for a path list at the original commit.
// A path absent from the commit's tree is a deletion (e.g. a rename source).
export function subsetEntries(commit: string, paths: string[]): FileSubset[] {
  return paths.map((path) => {
    const e = entryOf(commit, path);
    return e ? { path, ...e, deleted: false } : { path, mode: '', sha: '', deleted: true };
  });
}

// buildTree: temp index seeded from `parent` ('' = empty tree), then one
// --cacheinfo per file; returns the new tree sha. Real index untouched.
export function buildTree(parent: string, entries: FileSubset[]): string {
  const idx = step(['rev-parse', '--git-path', 'commit-splitter.index'], process.env, 'rev-parse');
  const env = { ...process.env, GIT_INDEX_FILE: idx };
  step(['read-tree', parent || '--empty'], env, 'read-tree');
  for (const e of entries) {
    if (e.deleted) {
      step(['update-index', '--force-remove', '--', e.path], env, `force-remove ${e.path}`);
    } else {
      step(['update-index', '--add', '--cacheinfo', `${e.mode},${e.sha},${e.path}`], env,
        `update-index ${e.path}`);
    }
  }
  return step(['write-tree'], env, 'write-tree');
}

// groupTree: parent tree + the group's blobs from `commit`.
export function groupTree(commit: string, parent: string, files: string[]): string {
  return buildTree(parent, subsetEntries(commit, files));
}

function step(args: string[], env: Record<string, string | undefined>, label: string): string {
  const r = run('git', args, { env });
  if (r.status !== 0) throw new CodedError(`git ${label} failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}
