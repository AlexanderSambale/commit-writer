// Fixture-git tests: inclusive range resolution, root, merge refusal,
// commit-tree identity/date preservation, file-level split tree construction.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { makeRepo, write, commitAll } from './fixture.ts';
import type { FixtureRepo } from './fixture.ts';
import {
  CodedError, changedFiles, commitTree, identityOf, parentOf, treeDiffEmpty, treeOf,
} from './git.ts';
import { baseOf, rangeFromFirstLast, resolveExact, resolveRange } from './range.ts';
import { groupTree } from './pipeline.ts';

function inRepo<T>(repo: FixtureRepo, fn: () => T): T {
  const prev = process.cwd();
  process.chdir(repo.dir);
  try {
    return fn();
  } finally {
    process.chdir(prev);
  }
}

// three commits on main: c1 (root), c2, c3
function setup(): { repo: FixtureRepo; c1: string; c2: string; c3: string } {
  const repo = makeRepo();
  write(repo.dir, 'a.ts', 'a\n');
  const c1 = commitAll(repo, 'init');
  write(repo.dir, 'b.ts', 'b\n');
  const c2 = commitAll(repo, 'second');
  write(repo.dir, 'c.ts', 'c\n');
  const c3 = commitAll(repo, 'third');
  repo.git(['checkout', '-q', 'main']);
  return { repo, c1, c2, c3 };
}

test('two-arg range is inclusive of START', () => {
  const { repo, c2, c3 } = setup();
  try {
    inRepo(repo, () => {
      const r = resolveRange(c2, c3);
      assert.deepEqual(r.parentRows.map((x) => x.sha), [c2, c3]);
    });
  } finally { repo.cleanup(); }
});

test('single hash means SHA^..HEAD', () => {
  const { repo, c2, c3 } = setup();
  try {
    inRepo(repo, () => {
      const r = resolveRange(c2);
      assert.deepEqual(r.parentRows.map((x) => x.sha), [c2, c3]);
      assert.equal(r.sha, c3);
    });
  } finally { repo.cleanup(); }
});

test('root commit as START yields a parentless base', () => {
  const { repo, c1, c2, c3 } = setup();
  try {
    inRepo(repo, () => {
      const r = resolveRange(c1, c3);
      assert.deepEqual(r.parentRows.map((x) => x.sha), [c1, c2, c3]);
      assert.equal(baseOf(r), '');
      assert.equal(r.parentRows[0].parent, '');
    });
  } finally { repo.cleanup(); }
});

test('single root hash = root..HEAD', () => {
  const { repo, c1 } = setup();
  try {
    inRepo(repo, () => {
      assert.equal(resolveRange(c1).parentRows.length, 3);
    });
  } finally { repo.cleanup(); }
});

test('a merge commit inside the range is refused', () => {
  const { repo, c2 } = setup();
  try {
    inRepo(repo, () => {
      repo.git(['checkout', '-q', '-b', 'side', 'main']);
      write(repo.dir, 'side.ts', 's\n');
      commitAll(repo, 'side');
      repo.git(['checkout', '-q', 'main']);
      write(repo.dir, 'd.ts', 'd\n');
      commitAll(repo, 'fourth');
      repo.git(['merge', '-q', '--no-ff', '-m', 'merge', 'side']);
      const head = repo.git(['rev-parse', 'HEAD']);
      assert.throws(() => resolveRange(c2, head), /linear history required/);
    });
  } finally { repo.cleanup(); }
});

test('empty range is refused', () => {
  const { repo, c3 } = setup();
  try {
    inRepo(repo, () => {
      assert.throws(() => resolveExact({ from: c3, to: c3 }), /range is empty/);
    });
  } finally { repo.cleanup(); }
});

test('commitTree preserves identity and dates verbatim', () => {
  const { repo, c2 } = setup();
  try {
    inRepo(repo, () => {
      const id = identityOf(c2);
      const sha = commitTree(treeOf(c2), parentOf(c2), 'wip', id);
      const got = identityOf(sha);
      assert.deepEqual(got, id);
      assert.equal(treeDiffEmpty(c2, sha), true);
    });
  } finally { repo.cleanup(); }
});

test('groupTree builds parent tree + only that group blobs', () => {
  const { repo, c1, c2 } = setup();
  try {
    inRepo(repo, () => {
      const tree = groupTree(c2, c1, ['b.ts']);
      const sha = commitTree(tree, c1, 'wip', identityOf(c2));
      assert.deepEqual(changedFiles(sha), ['b.ts']);
      assert.equal(treeDiffEmpty(c2, sha), true);
    });
  } finally { repo.cleanup(); }
});

test('a split chain reconstructs the original tree exactly', () => {
  const { repo, c1, c2 } = setup();
  try {
    inRepo(repo, () => {
      // c2 touches only b.ts; split it into two groups to prove chaining.
      const t1 = groupTree(c2, c1, []);
      const s1 = commitTree(t1, c1, 'wip', identityOf(c2));
      const t2 = groupTree(c2, s1, ['b.ts']);
      const s2 = commitTree(t2, s1, 'wip', identityOf(c2));
      assert.equal(treeDiffEmpty(c2, s2), true);
      assert.equal(changedFiles(s2).join(), 'b.ts');
    });
  } finally { repo.cleanup(); }
});

test('rangeFromFirstLast rebuilds the inclusive span (root-aware)', () => {
  const { repo, c1, c3 } = setup();
  try {
    inRepo(repo, () => {
      const r = rangeFromFirstLast(c1, c3);
      assert.equal(r.parentRows.length, 3);
      assert.equal(baseOf(r), '');
    });
  } finally { repo.cleanup(); }
});

// A mid-history span must hang off the commit before FIRST, not off FIRST's
// own parent chain: otherwise a rewritten chain silently drops every earlier
// commit of the original branch from the produced branch.
test('rangeFromFirstLast keeps the chain base for a mid-history span', () => {
  const { repo, c1, c2, c3 } = setup();
  try {
    inRepo(repo, () => {
      const r = rangeFromFirstLast(c2, c3);
      assert.deepEqual(r.parentRows.map((x) => x.sha), [c2, c3]);
      assert.equal(baseOf(r), c1);
    });
  } finally { repo.cleanup(); }
});

test('groupTree handles a deletion (rename source) in a split group', () => {
  const repo = makeRepo();
  try {
    write(repo.dir, 'old.ts', 'x\n');
    const c1 = commitAll(repo, 'init');
    repo.git(['mv', 'old.ts', 'new.ts']);
    const c2 = commitAll(repo, 'rename');
    inRepo(repo, () => {
      // changedFiles with --no-renames sees the delete + add.
      assert.deepEqual(changedFiles(c2).sort(), ['new.ts', 'old.ts']);
      const t1 = groupTree(c2, c1, ['old.ts']); // deletion group
      const s1 = commitTree(t1, c1, 'wip', identityOf(c2));
      const t2 = groupTree(c2, s1, ['new.ts']); // addition group
      const s2 = commitTree(t2, s1, 'wip', identityOf(c2));
      assert.equal(treeDiffEmpty(c2, s2), true);
    });
  } finally { repo.cleanup(); }
});

test('resolveExact on a missing ancestor errors', () => {
  const { repo, c1, c3 } = setup();
  try {
    inRepo(repo, () => {
      assert.throws(() => resolveExact({ from: c3, to: c1 }), CodedError);
    });
  } finally { repo.cleanup(); }
});
