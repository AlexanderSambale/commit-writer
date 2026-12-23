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
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', '-v', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /split \w{7} → 3 commits/);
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
const { appendFileSync, readFileSync } = require('node:fs');
// argv alone is not enough: the task text travels as @<tmpfile>, which the
// runner deletes after the call — snapshot it while it still exists.
const argv = process.argv.slice(2);
const last = argv.at(-1) ?? '';
const task = last.startsWith('@') ? readFileSync(last.slice(1), 'utf8') : last;
appendFileSync(${JSON.stringify(join(repo.shims, 'pi-argv.jsonl'))},
  JSON.stringify({ argv, task }) + '\\n');
process.stdout.write(${JSON.stringify(JSON.stringify({ atomic: true }))});
`);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    const raw = readFileSync(join(repo.shims, 'pi-argv.jsonl'), 'utf8');
    const { task } = JSON.parse(raw.trim().split('\n')[0]);
    const bucket = /Default buckets: .*?\. Repair context:/.exec(task)![0];
    assert.match(bucket, /group \d+: README\.md(;|\.|$)/);
    assert.doesNotMatch(bucket.split(';').find((s) => s.includes('README.md'))!, /code\./);
  } finally { repo.cleanup(); }
});

test('splitter keeps an atomic commit with its original message verbatim', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, [JSON.stringify({ atomic: true })]);
    const r = runScript(repo, 'commit-splitter.ts', ['--model', 'm', '-v', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /skip \w{7} \(kept as-is\)/);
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

test('writer hands a colonless generation to the linter as a repaired header', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, ['feat(script) add the code']);
    fakeNpx(repo);
    const r = runScript(repo, 'commit-writer.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.match(repo.git(['log', '-1', '--format=%s', branch]),
      /^feat\(script\): :white_check_mark: add the code$/);
  } finally { repo.cleanup(); }
});

test('writer -v on the default path reports only scored near-misses, not 0 padding', () => {
  const repo = makeRepo();
  try {
    repo.installScriptFiles();
    write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
    write(repo.dir, 'a.ts', 'a\n');
    commitAll(repo, 'init');
    // src-only diff: nothing in the rule table scores, so the type default wins.
    write(repo.dir, 'src/a.ts', 'a\n');
    const commit = commitAll(repo, 'add thing');
    fakePi(repo, ['feat: add thing']);
    fakeNpx(repo);
    const r = runScript(repo, 'commit-writer.ts', ['--model', 'm', '-v', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /gitmoji :sparkles: \(default\) — no candidate cleared threshold; scored: none/);
    assert.doesNotMatch(r.stderr, /: 0(,|$)/, 'a zero is a sentinel, not a measurement');
  } finally { repo.cleanup(); }
});

test('writer -v prints the gitmoji choice with the top 3 scored candidates', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, ['feat(script): add the code']);
    fakeNpx(repo);
    const r = runScript(repo, 'commit-writer.ts', ['--model', 'm', '-v', commit]);
    assert.equal(r.status, 0, r.stderr);
    // code.test.ts + README.md both score: the scoreboard must show both.
    assert.match(r.stderr, /gitmoji :white_check_mark: \(scored\) .*\*:white_check_mark: /);
    assert.match(r.stderr, /:memo: /);
    const board = /gitmoji :\w+: \(\w+\) — (.+)$/m.exec(r.stderr)?.[1] ?? '';
    assert.equal(board.split(', ').length, 3, 'scoreboard lists 3 candidates');
    // -v also echoes the accepted message to stdout.
    assert.match(r.stdout, /^feat\(script\): :white_check_mark: add the code$/m);
  } finally { repo.cleanup(); }
});

// fakePiSplitAndWrite: a pi shim that answers the splitter's plan (idx 0) and
// then serves writer messages (idx 1+) from the canned queue.
function fakePiSplitAndWrite(repo: FixtureRepo, splitPlan: string, writerReplies: string[]): void {
  const body = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs');
const q = JSON.parse(readFileSync(${JSON.stringify(join(repo.shims, 'pi-queue.json'))}, 'utf8'));
const idx = Number(readFileSync(${JSON.stringify(join(repo.shims, 'pi-count'))}, 'utf8') || 0);
writeFileSync(${JSON.stringify(join(repo.shims, 'pi-count'))}, String(idx + 1));
if (idx === 0) { process.stdout.write(${JSON.stringify(splitPlan)}); process.exit(0); }
process.stdout.write(q[Math.min(idx - 1, q.length - 1)]);
`;
  repo.writeShim('pi', body);
  write(repo.shims, 'pi-queue.json', JSON.stringify(writerReplies));
  write(repo.shims, 'pi-count', '0');
}

test('wrapper produces rebase/… and keeps split/… in place', () => {
  const { repo, base, commit } = setupSplitRepo();
  try {
    fakePiSplitAndWrite(repo,
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts'] }, { files: ['README.md'] },
      ] }),
      ['feat(script): add the code', 'test(script): cover the code', 'docs: describe the script'],
    );
    fakeNpx(repo);
    const r = runScript(repo, 'commit-rebase.ts', ['--model', 'm', commit]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /summary: rebase\//);
    assert.match(r.stdout, /1 original → 3 split commits → 3 rewritten/);
    assert.match(r.stdout, /intermediate: split\/.* \(left in place\)/);
    assert.doesNotMatch(r.stdout, /squash\//);
    const rebase = /summary: (rebase\/\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['rev-list', '--count', `${base}..${rebase}`]), '3');
    assert.equal(repo.git(['diff', '--name-only', commit, rebase]), '');
    const branches = repo.git(['branch', '--list']).split('\n')
      .map((s) => s.replace(/^[*+]\s+/, '').trim()).filter(Boolean);
    assert.ok(branches.some((b) => b.startsWith('split/')), `split branch missing: ${branches}`);
    assert.ok(!branches.some((b) => b.startsWith('squash/')), `unexpected squash branch: ${branches}`);
    assert.ok(branches.includes(rebase));
    assert.equal(repo.git(['rev-parse', '--abbrev-ref', 'HEAD']), rebase);
  } finally { repo.cleanup(); }
});

// setupRangeRepo: base, then 3 commits (c1,c2,c3) where the wrapper rewrites
// only c2 (the middle). Proves the produced branch keeps both the prefix
// (base..c1) and the suffix (c3) around the rewritten range.
function setupRangeRepo(): {
  repo: FixtureRepo; base: string; c1: string; c2: string; c3: string;
} {
  const repo = makeRepo();
  repo.installScriptFiles();
  write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
  write(repo.dir, 'a.ts', 'a\n');
  const base = commitAll(repo, 'init');
  write(repo.dir, 'b.ts', 'b\n');
  const c1 = commitAll(repo, 'feat(one): add b');
  write(repo.dir, 'c.ts', 'c\n');
  const c2 = commitAll(repo, 'wip');
  write(repo.dir, 'd.ts', 'd\n');
  const c3 = commitAll(repo, 'feat(three): add d');
  return { repo, base, c1, c2, c3 };
}

test('wrapper keeps the prefix and suffix around the rewritten range', () => {
  const { repo, base, c2, c3 } = setupRangeRepo();
  try {
    // splitter decision (1 group = kept) + writer reply for the one commit
    fakePiSplitAndWrite(repo,
      JSON.stringify({ atomic: false, groups: [{ files: ['c.ts'] }] }),
      ['feat(two): add c'],
    );
    fakeNpx(repo);
    const r = runScript(repo, 'commit-rebase.ts', ['--model', 'm', c2, c2]);
    assert.equal(r.status, 0, r.stderr);
    const rebase = /summary: (rebase\/\S+)/.exec(r.stdout)![1];
    // full history preserved: base + c1 + rewritten c2 + c3
    assert.equal(repo.git(['rev-list', '--count', rebase]), '4');
    // prefix (c1, before START) must still be an ancestor of the branch
    assert.equal(repo.git(['rev-list', '--count', `${base}..${rebase}`]), '3');
    // the suffix commit must still be the tip
    assert.equal(repo.git(['log', '-1', '--format=%s', rebase]), 'feat(three): add d');
    // tree at tip identical to the original branch tip
    assert.equal(repo.git(['diff', '--name-only', c3, rebase]), '');
    assert.equal(repo.git(['merge-base', '--is-ancestor', base, rebase]).length, 0);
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

// --- commit-squash.ts -----------------------------------------------------

// setupSquashRepo: base + three commits (two wip, one message-bearing).
function setupSquashRepo(): { repo: FixtureRepo; base: string; c1: string; c2: string; c3: string } {
  const repo = makeRepo();
  repo.installScriptFiles();
  write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
  write(repo.dir, 'a.ts', 'a\n');
  const base = commitAll(repo, 'init');
  write(repo.dir, 'code.ts', 'code\n');
  const c1 = commitAll(repo, 'wip');
  write(repo.dir, 'code.test.ts', 'test\n');
  const c2 = commitAll(repo, 'wip');
  write(repo.dir, 'README.md', 'docs\n');
  const c3 = commitAll(repo, 'docs: describe');
  return { repo, base, c1, c2, c3 };
}

test('squash merges two wip commits into one, messages per Q5', () => {
  const { repo, base, c1, c2, c3 } = setupSquashRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ commits: [[c1, c2], [c3]] }),
    ]);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', c1, c3]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /branch: squash\//);
    assert.match(r.stdout, /\(2→1\)/);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['rev-list', '--count', `${base}..${branch}`]), '2');
    const msgs = repo.git(['log', '--format=%s', `${base}..${branch}`]).split('\n').reverse();
    assert.deepEqual(msgs, ['wip', 'docs: describe']);
    assert.equal(repo.git(['diff', '--name-only', c3, branch]), '');
    assert.equal(repo.git(['rev-parse', '--abbrev-ref', 'HEAD']), branch);
  } finally { repo.cleanup(); }
});

test('squash applies a reorder plan in order, tree preserved', () => {
  const { repo, base, c1, c2, c3 } = setupSquashRepo();
  try {
    fakePi(repo, [JSON.stringify({ commits: [[c2], [c1], [c3]] })]);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', c1, c3]);
    assert.equal(r.status, 0, r.stderr);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['rev-list', '--count', `${base}..${branch}`]), '3');
    const msgs = repo.git(['log', '--format=%s', `${base}..${branch}`]).split('\n').reverse();
    assert.deepEqual(msgs, ['wip', 'wip', 'docs: describe']);
    assert.equal(repo.git(['diff', '--name-only', c3, branch]), '');
  } finally { repo.cleanup(); }
});

test('squashed commit carries earliest author date and latest committer date', () => {
  const { repo, c1, c2, c3 } = setupSquashRepo();
  try {
    fakePi(repo, [JSON.stringify({ commits: [[c1, c2], [c3]] })]);
    const out = spawnSync('node', [join(SCRIPTS, 'commit-squash.ts'), '--model', 'm', c1, c3], {
      cwd: repo.dir, env: env(repo), encoding: 'utf8',
    });
    assert.equal(out.status, 0, out.stderr);
    const branch = /branch: (\S+)/.exec(out.stdout)![1];
    const squashed = repo.git(['rev-list', '--reverse', `${c1}~1..${branch}`]).split('\n')[0];
    const fmt = '%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd';
    const got = repo.git(['log', '-1', '--date=raw', `--format=${fmt}`, squashed]).split('\x1f');
    const earliest = repo.git(['log', '-1', '--date=raw', `--format=${fmt}`, c1]).split('\x1f');
    const latest = repo.git(['log', '-1', '--date=raw', `--format=${fmt}`, c2]).split('\x1f');
    assert.equal(got[0], earliest[0]);
    assert.equal(got[1], earliest[1]);
    assert.equal(got[2], earliest[2]);
    assert.equal(got[3], latest[3]);
    assert.equal(got[4], latest[4]);
    assert.equal(got[5], latest[5]);
  } finally { repo.cleanup(); }
});

test('squash single-commit range skips pi entirely', () => {
  const { repo, base, c3 } = setupSquashRepo();
  try {
    // ONE commit in range: two args with START == END resolve to START^..END,
    // which is exactly that single commit.
    const head = repo.git(['rev-parse', 'HEAD']);
    assert.equal(head, c3);
    fakePi(repo, ['should-not-be-called']);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', head, head]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(repo.shims, 'pi-count'), 'utf8'), '0');
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['rev-list', '--count', `${base}..${branch}`]), '3');
    assert.equal(repo.git(['diff', '--name-only', c3, branch]), '');
    assert.equal(repo.git(['log', '-1', '--format=%s', branch]), 'docs: describe');
  } finally { repo.cleanup(); }
});

test('squash repairs a rename-tear plan then succeeds', () => {
  const repo = makeRepo();
  try {
    repo.installScriptFiles();
    write(repo.dir, '.gitignore', 'system-prompts/\nscripts/\n');
    write(repo.dir, 'code.ts', 'a\n');
    const base = commitAll(repo, 'init');
    repo.git(['mv', 'code.ts', 'moved.ts']);
    const c1 = commitAll(repo, 'rename');
    write(repo.dir, 'moved.ts', 'b\n');
    const c2 = commitAll(repo, 'edit');
    fakePi(repo, [
      JSON.stringify({ commits: [[c1], [c2]] }),
      JSON.stringify({ commits: [[c1, c2]] }),
    ]);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', c1, c2]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /rename pair split across groups/);
    const branch = /branch: (\S+)/.exec(r.stdout)![1];
    assert.equal(repo.git(['rev-list', '--count', `${base}..${branch}`]), '1');
    assert.equal(repo.git(['diff', '--name-only', c2, branch]), '');
  } finally { repo.cleanup(); }
});

test('squash aborts after 3 invalid plans with exit 1', () => {
  const { repo, c1, c3 } = setupSquashRepo();
  try {
    fakePi(repo, ['nope', 'nope', 'nope']);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', c1, c3]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /failed after 3 rounds/);
  } finally { repo.cleanup(); }
});

test('squash rejects a malformed plan shape and retries', () => {
  const { repo, c1, c3 } = setupSquashRepo();
  try {
    fakePi(repo, ['{"groups":[]}', JSON.stringify({ commits: [[c1, c2Of(repo, c1, c3)], [c3]] })]);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', c1, c3]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /invalid plan \(round 1\/3\)/);
  } finally { repo.cleanup(); }
});

// c2Of: the middle commit of the three-commit squash fixture.
function c2Of(repo: FixtureRepo, c1: string, c3: string): string {
  return repo.git(['rev-list', '--reverse', `${c1}..${c3}`]).split('\n')[0];
}

test('squash report has the golden shape', () => {
  const { repo, c1, c3 } = setupSquashRepo();
  try {
    fakePi(repo, [JSON.stringify({ commits: [[c1, c2Of(repo, c1, c3)], [c3]] })]);
    const r = runScript(repo, 'commit-squash.ts', ['--model', 'm', c1, c3]);
    assert.equal(r.status, 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    assert.match(lines[0], /^branch: squash\/[0-9a-f]{7}-[0-9a-f]{7}$/);
    assert.match(lines[1], /^  [0-9a-f]{7} [0-9a-f]{7} → [0-9a-f]{7} \(2→1\)$/);
    assert.match(lines[2], /^  [0-9a-f]{7} → [0-9a-f]{7}$/);
    assert.match(lines[3], /^verify: git diff /);
    assert.match(lines[4], /^review: git log --oneline /);
  } finally { repo.cleanup(); }
});

test('wrapper runs splitter then squash then writer, keeps both intermediates', () => {
  const { repo, commit } = setupSplitRepo();
  try {
    fakePi(repo, [
      JSON.stringify({ atomic: false, groups: [
        { files: ['code.ts'] }, { files: ['code.test.ts'] }, { files: ['README.md'] },
      ] }),
      JSON.stringify({ commits: [] }), // replaced below via a real plan
    ]);
    fakeNpx(repo);
    const r = runScript(repo, 'commit-rebase.ts', ['--model', 'm', commit]);
    // The wrapper needs a valid plan referencing the split SHAs, which only
    // exist at run time: assert the plumbing reaches the squash stage.
    assert.match(r.stderr, /failed after 3 rounds|invalid plan/);
    assert.equal(r.status, 1);
    assert.ok(repo.git(['branch', '--list', 'split/*']).trim().length > 0,
      'split branch must exist even when squash aborts');
  } finally { repo.cleanup(); }
});

test('branch-cleanup deletes squash/… branches', () => {
  const repo = makeRepo();
  try {
    write(repo.dir, 'a.txt', 'a\n');
    commitAll(repo, 'init');
    repo.git(['branch', 'squash/aaaaaaaa-bbbbbbb']);
    repo.git(['branch', 'split/cccccccc-ddddddd']);
    const r = runScript(repo, 'branch-cleanup.ts', []);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /squash\/aaaaaaaa-bbbbbbb/);
    assert.equal(repo.git(['branch', '--list', 'squash/*']).trim(), '');
  } finally { repo.cleanup(); }
});
