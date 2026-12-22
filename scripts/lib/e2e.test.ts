// e2e tests: fake `pi` + fake `npx` shims on PATH, real scripts run as child
// processes inside a fixture repo.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { makeRepo, write, commitAll } from './fixture.ts';
import type { FixtureRepo } from './fixture.ts';

const SCRIPTS = join(import.meta.dirname, '..');

function env(repo: FixtureRepo): NodeJS.ProcessEnv {
  return { ...process.env, PATH: `${repo.shims}:${process.env.PATH}` };
}

function runScript(repo: FixtureRepo, script: string, args: string[]) {
  return spawnSync('node', [join(SCRIPTS, script), ...args], {
    cwd: repo.dir, env: env(repo), encoding: 'utf8',
  });
}

// fakePi: a pi shim that replies with the next line of a canned queue.
function fakePi(repo: FixtureRepo, replies: string[]): void {
  const body = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const queue = JSON.parse(readFileSync(${JSON.stringify(join(repo.shims, 'pi-queue.json'))}, 'utf8'));
const idx = Number(readFileSync(${JSON.stringify(join(repo.shims, 'pi-count'))}, 'utf8') || 0);
const out = queue[Math.min(idx, queue.length - 1)];
require('node:fs').writeFileSync(${JSON.stringify(join(repo.shims, 'pi-count'))}, String(idx + 1));
process.stdout.write(out);
`;
  repo.writeShim('pi', body);
  write(repo.shims, 'pi-queue.json', JSON.stringify(replies));
  write(repo.shims, 'pi-count', '0');
}

// fakeNpx: a commitlint shim; fails unless the message matches the header shape.
function fakeNpx(repo: FixtureRepo): void {
  const body = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--version')) { process.stdout.write('21.0.0\\n'); process.exit(0); }
const msg = readFileSync(0, 'utf8').trim();
const noGitmoji = process.env.COMMIT_LINT_NO_GITMOJI === '1';
const header = /^(\\w+)(\\(([a-z0-9-]+)\\))?(!?):\\s*(.+)$/.exec(msg.split('\\n')[0]);
const withMoji = /^(\\w+)(\\(([a-z0-9-]+)\\))?(!?): :([a-z0-9_+-]+): (.+)$/.exec(msg.split('\\n')[0]);
const ok = noGitmoji ? !!header : !!withMoji;
if (!ok) { process.stderr.write('bad message: ' + msg.split('\\n')[0] + '\\n'); process.exit(1); }
process.exit(0);
`;
  repo.writeShim('npx', body);
}

// setupSplitRepo: base commit, then one mixed commit touching 3 files.
// Script files are installed first and gitignored so they never show up in a
// commit's changed-files list (changedFiles reads the index-tracked diff).
function setupSplitRepo(): { repo: FixtureRepo; base: string; commit: string } {
  const repo = makeRepo();
  repo.installScriptFiles();
  write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
  write(repo.dir, 'a.ts', 'a\n');
  const base = commitAll(repo, 'init');
  write(repo.dir, 'code.ts', 'code\n');
  write(repo.dir, 'code.test.ts', 'test\n');
  write(repo.dir, 'README.md', 'docs\n');
  const commit = commitAll(repo, 'do many things');
  return { repo, base, commit };
}

test('splitter splits a mixed commit into 3 wip commits, tree preserved', () => {
  const { repo, base, commit } = setupSplitRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts'] }, { files: ['README.md'] },
      ] }),
    ]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /branch: split\//);
    assert.match(r.stdout, /\(1→3\)/);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    const count = repo.git(['rev-list', '--count', `${base}..${branch}`]);
    assert.equal(count, '3');
    const msgs = repo.git(['log', '--format=%s', `${base}..${branch}`]).split('\n');
    assert.deepEqual(msgs, ['wip', 'wip', 'wip']);
    assert.equal(repo.git(['diff', '--name-only', commit, branch]), '');
    assert.equal(repo.git(['rev-parse', '--abbrev-ref', 'HEAD']), branch);
  } finally { repo.cleanup(); }
});

test('splitter keeps a rename pair inside one split group (4948ce4 shape)', () => {
  const repo = makeRepo();
  try {
    repo.installScriptFiles();
    write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
    write(repo.dir, 'docs/.keep', '');
    write(repo.dir, '.pi/agent/prompts/commit-rewrite.md', '# rules\n');
    write(repo.dir, 'code.ts', 'old\n');
    const base = commitAll(repo, 'init');
    repo.git(['mv', '.pi/agent/prompts/commit-rewrite.md', 'docs/commit-rewrite.md']);
    write(repo.dir, 'code.ts', 'new\n');
    const commit = commitAll(repo, 'refactor + docs move');
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] },
        { files: ['.pi/agent/prompts/commit-rewrite.md'] }, // one side names the pair
      ] }),
    ]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', '-v', commit]);
    assert.equal(r.status, 0, r.stderr);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    const count = repo.git(['rev-list', '--count', `${base}..${branch}`]);
    assert.equal(count, '2');
    assert.equal(repo.git(['diff', '--name-only', commit, branch]), '');
    // the split must not leave a dangling delete: every group commit carries
    // the rename pair whole, so the final tree sees R100, not D + A
    const last = repo.git(['rev-list', '-n', '1', branch]);
    assert.deepEqual(repo.git(['diff', '--name-status', '-M', `${base}`, last]).split('\n').sort(),
      ['M\tcode.ts', 'R100\t.pi/agent/prompts/commit-rewrite.md\tdocs/commit-rewrite.md']
        .sort());
  } finally { repo.cleanup(); }
});

test('splitter rejects a rename torn across groups, then repairs', () => {
  const repo = makeRepo();
  try {
    repo.installScriptFiles();
    write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
    write(repo.dir, 'old.md', '# a\n');
    commitAll(repo, 'init');
    repo.git(['mv', 'old.md', 'new.md']);
    const commit = commitAll(repo, 'move a doc');
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['old.md'] }, { files: ['new.md'] },
      ] }),
      JSON.stringify({ atomic: false, groups: [{ files: ['old.md', 'new.md'] }] }),
    ]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', '-v', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /rename pair split across groups/);
  } finally { repo.cleanup(); }
});

test('splitter task line carries the markdown bucket hint', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    repo.writeShim('pi', `#!/usr/bin/env node
require('node:fs').appendFileSync(${JSON.stringify(join(repo.shims, 'pi-argv.jsonl'))},
  JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(${JSON.stringify(JSON.stringify({ atomic: true }))});
`);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    const raw = readFileSync(join(repo.shims, 'pi-argv.jsonl'), 'utf8');
    const task = JSON.parse(raw.trim().split('\n')[0]).at(-1);
    const bucket = /Default buckets: .*?\. Repair context:/.exec(task)![0];
    assert.match(bucket, /group \d+: README\.md(;|\.|$)/);
    assert.doesNotMatch(bucket.split(';').find((s) => s.includes('README.md'))!, /code\./);
  } finally { repo.cleanup(); }
});

test('splitter keeps an atomic commit with its original message verbatim', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, [JSON.stringify({ atomic: true })]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /kept commits/);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['log', '-1', '--format=%B', branch]), 'do many things');
  } finally { repo.cleanup(); }
});

test('splitter repairs an invalid partition then succeeds', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [{ files: ['code.ts'] }] }), // missing files
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts', 'README.md'] },
      ] }),
    ]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /invalid decision \(round 1\/3\)/);
    assert.match(r.stdout, /\(1→2\)/);
  } finally { repo.cleanup(); }
});

test('splitter aborts after 3 invalid rounds with diagnostics', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, ['nope', 'nope', 'nope']);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /failed after 3 rounds/);
  } finally { repo.cleanup(); }
});

test('writer rewrites wip messages on the split branch into conventional form', () => {
  const { repo, base, commit } = setupSplitRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts'] }, { files: ['README.md'] },
      ] }),
      'feat(script): add the code',
      'test(script): cover the code',
      'docs: describe the script',
    ]);
    fakeNpx(repo);
    const split = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(split.status, 0, split.stderr);
    const splitBranch = /branch: (\S+)/.exec(split.stdout)![1];
    // The splitter checked out split/…; the writer runs over the split
    // range's span (base..split-tip), same handoff the wrapper does.
    const write = runScript(repo, 'commit-writer.ts', ['--model', 'm', base, splitBranch]);
    assert.equal(write.status, 0, write.stderr);
    assert.match(write.stdout, /branch: rewrite\//);
    const branch = /branch: (\S+)/.exec(write.stdout)![1];
    // base..splitBranch inclusive = base + 3 split commits, all rewritten.
    const msgs = repo.git(['log', '--format=%s', branch]).split('\n')
      .filter(Boolean).slice(-4).reverse();
    assert.equal(msgs.length, 4);
    for (const m of msgs) assert.match(m, /^(feat|test|docs)(\([a-z0-9-]+\))?: :[a-z0-9_+-]+: /);
    assert.equal(repo.git(['diff', '--name-only', commit, branch]), '');
  } finally { repo.cleanup(); }
});

test('writer repair loop excludes gitmoji on the pre-insertion lint', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, ['feat(script): add the code']);
    fakeNpx(repo);
    const r = runScript(repo, 'commit-writer.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.match(repo.git(['log', '-1', '--format=%s', branch]),
      /^feat\(script\): :white_check_mark: add the code$/);
  } finally { repo.cleanup(); }
});

test('wrapper produces rebase/… and keeps split/… in place', () => {
  const { repo, base, commit } = setupSplitRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts'] }, { files: ['README.md'] },
      ] }),
      'feat(script): add the code',
      'test(script): cover the code',
      'docs: describe the script',
    ]);
    fakeNpx(repo);
    const r = runScript(repo, 'commit-rebase.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /summary: rebase\//);
    const rebase = /summary: (rebase\/\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['rev-list', '--count', `${base}..${rebase}`]), '3');
    assert.equal(repo.git(['diff', '--name-only', commit, rebase]), '');
    const branches = repo.git(['branch', '--list']).split('\n')
      .map((s) => s.replace(/^[*+]\s+/, '').trim()).filter(Boolean);
    assert.ok(branches.some((b) => b.startsWith('split/')), `split branch missing: ${branches}`);
    assert.ok(branches.includes(rebase));
    assert.equal(repo.git(['rev-parse', '--abbrev-ref', 'HEAD']), rebase);
  } finally { repo.cleanup(); }
});

test('root commit as START splits from a parentless base', () => {
  const repo = makeRepo();
  try {
    repo.installScriptFiles();
    write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
    write(repo.dir, 'a.ts', 'a\n');
    write(repo.dir, 'b.ts', 'b\n');
    const root = commitAll(repo, 'root commit');
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['.gitignore', 'a.ts'] }, { files: ['b.ts'] },
      ] }),
    ]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', root]);
    assert.equal(r.status, 0, r.stderr);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    const rows = repo.git(['rev-list', '--parents', '--reverse', branch]).split('\n');
    assert.equal(rows.length, 2);
    assert.equal(rows[0].split(' ').length, 1, 'first split commit must be parentless');
    assert.equal(repo.git(['diff', '--name-only', root, branch]), '');
  } finally { repo.cleanup(); }
});

test('golden CLI report shape: splitter + writer', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts'] }, { files: ['README.md'] },
      ] }),
      'docs: describe the commit',
    ]);
    fakeNpx(repo);
    const sp = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(sp.status, 0, sp.stderr);
    const lines = sp.stdout.trim().split('\n');
    assert.match(lines[0], /^branch: split\/[0-9a-f]{7}-[0-9a-f]{7}$/);
    assert.match(lines[1], /^  [0-9a-f]{7} → ([0-9a-f]{7} ){3}\(1→3\)$/);
    assert.match(lines[2], /^verify: git diff [0-9a-f]{40}\.\.split\/.* \(must be empty\)$/);
    assert.match(lines[3], /^review: git log --oneline /);
    const br = /branch: (\S+)/.exec(sp.stdout)![1];
    const wr = runScript(repo, 'commit-writer.ts', ['--model', 'm', br]);
    assert.equal(wr.status, 0, wr.stderr);
    const wl = wr.stdout.trim().split('\n');
    assert.match(wl[0], /^branch: rewrite\/[0-9a-f]{7}-[0-9a-f]{7}$/);
    assert.match(wl[wl.length - 2], /^verify: git diff /);
    assert.match(wl[wl.length - 1], /^review: git log --oneline /);
  } finally { repo.cleanup(); }
});

test('usage error exits 2', () => {
  const repo = makeRepo();
  try {
    const r = runScript(repo, 'commit-splitter.ts', []);
    assert.equal(r.status, 2);
  } finally { repo.cleanup(); }
});
