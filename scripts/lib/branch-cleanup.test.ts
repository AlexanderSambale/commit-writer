// branch-cleanup: delete scratch branches (split/, rewrite/, rebase/) except
// the currently checked-out branch.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { makeRepo, write, commitAll } from './fixture.ts';
import type { FixtureRepo } from './fixture.ts';
import { isScratchBranch, selectBranchesToDelete } from './branch-cleanup.ts';

const SCRIPTS = join(import.meta.dirname, '..');

function runCleanup(repo: FixtureRepo, args: string[] = []) {
  return spawnSync('node', [join(SCRIPTS, 'branch-cleanup.ts'), ...args], {
    cwd: repo.dir, encoding: 'utf8',
  });
}

function seedBranches(repo: FixtureRepo): void {
  write(repo.dir, 'a.txt', 'a\n');
  commitAll(repo, 'init');
  for (const b of ['main', 'rebase/1111111-2222222', 'rewrite/3333333-4444444', 'split/5555555-6666666', 'feature/x']) {
    repo.git(['branch', b]);
  }
  repo.git(['checkout', '-q', 'rebase/1111111-2222222']);
}

function branchNames(repo: FixtureRepo): string[] {
  return repo.git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').sort();
}

test('isScratchBranch matches only split/rewrite/rebase prefixes', () => {
  assert.equal(isScratchBranch('split/a-b'), true);
  assert.equal(isScratchBranch('rewrite/a-b'), true);
  assert.equal(isScratchBranch('rebase/a-b'), true);
  assert.equal(isScratchBranch('feature/split'), false);
  assert.equal(isScratchBranch('main'), false);
});

test('selectBranchesToDelete skips the current branch', () => {
  const all = ['main', 'split/a', 'rewrite/b', 'rebase/c'];
  const picked = selectBranchesToDelete(all, 'split/a');
  assert.deepEqual(picked, ['rewrite/b', 'rebase/c']);
});

test('cleanup deletes scratch branches, keeps current branch and non-scratch', () => {
  const repo = makeRepo();
  try {
    seedBranches(repo);
    const r = runCleanup(repo);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(branchNames(repo), [
      'feature/x', 'main', 'rebase/1111111-2222222', 'rewrite/3333333-4444444', 'split/5555555-6666666',
    ].filter((b) => b !== 'rewrite/3333333-4444444' && b !== 'split/5555555-6666666').sort());
    assert.equal(repo.git(['rev-parse', '--abbrev-ref', 'HEAD']), 'rebase/1111111-2222222');
  } finally {
    repo.cleanup();
  }
});

test('cleanup deletes unmerged scratch branches (non-force behavior)', () => {
  const repo = makeRepo();
  try {
    write(repo.dir, 'a.txt', 'a\n');
    commitAll(repo, 'init');
    repo.git(['checkout', '-q', '-b', 'split/abc-def']);
    write(repo.dir, 'b.txt', 'b\n');
    commitAll(repo, 'unmerged work');
    repo.git(['checkout', '-q', 'main']);
    const r = runCleanup(repo);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(branchNames(repo), ['main']);
  } finally {
    repo.cleanup();
  }
});

test('dry run reports branches without deleting', () => {
  const repo = makeRepo();
  try {
    seedBranches(repo);
    const r = runCleanup(repo, ['--dry-run']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /rewrite\/3333333-4444444/);
    assert.ok(branchNames(repo).includes('rewrite/3333333-4444444'));
  } finally {
    repo.cleanup();
  }
});
