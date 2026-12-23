#!/usr/bin/env node
// Squash and reorder commits in a range via a noninteractive pi agent. One pi
// call for the whole range: the agent returns an ordered plan covering every
// input SHA exactly once. History is rebuilt with `git commit-tree` plumbing
// on a new branch `squash/<start7>-<end7>`; HEAD is checked out to it.
//
// Messages: a group of >= 2 commits gets the literal message `wip`, a
// singleton keeps its original message verbatim. Author identity/date come
// from the group's earliest source commit, committer identity/date from its
// latest. No lint runs here.
//
// Usage: commit-squash.ts --model <pattern> [--thinking <level>] <START> [END]
// Range is INCLUSIVE of START. A single hash means `SHA^..HEAD`.

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseArgs } from './lib/args.ts';
import { assetPath } from './lib/paths.ts';
import { parsePlanStrict, validatePlan } from './lib/squash.ts';
import type { CommitInfo, SquashPlan } from './lib/squash.ts';
import type { Change } from './lib/git.ts';
import {
  CodedError, changesOf, commitTree, git, hasCommand, identityOf, repoRoot, treeDiffEmpty,
  treeOf,
} from './lib/git.ts';
import type { Identity } from './lib/git.ts';
import { repairLoop, runPi, stripFences } from './lib/generate.ts';
import { baseOf, resolveRange } from './lib/range.ts';
import type { Range } from './lib/range.ts';

const NAME = 'commit-squash';
const PROMPT = 'system-prompts/commit-squash.md';
const MAX_ROUNDS = 3;

export interface SquashOpts {
  model: string;
  thinking?: string;
  range: Range;
  branch?: string;
}

export interface SquashResult {
  branch: string;
  commits: Array<{ original: string[]; new: string }>;
}

function preflight(): void {
  if (!hasCommand('pi')) throw new CodedError('pi not found on PATH');
  if (!hasCommand('node')) throw new CodedError('node not found on PATH');
  if (!hasCommand('git')) throw new CodedError('git not found on PATH');
  process.chdir(repoRoot());
  assetPath(PROMPT);
}

// changeTable: name-status rows the model may reason about (renames shown as
// pairs so the D/A illusion of `--no-renames` never reaches the agent).
function changeTable(changes: Change[]): string {
  return changes
    .map((c) => (c.oldPath ? `${c.status}\t${c.oldPath} -> ${c.path}` : `${c.status}\t${c.path}`))
    .join('\n');
}

// COMMIT_BLOCK_MAX: per-commit diff budget. A 50-commit range carries ~180KB of
// `git show` output, and a wide context plus the answer overflows the model's
// output budget ("Response was truncated") on non-reasoning models. Truncated
// slices are marked and sliced at a line boundary.
const COMMIT_BLOCK_MAX = 2000;

// truncateDiff: slice a diff to `max` bytes on a line boundary, marking it.
function truncateDiff(diff: string, max: number): string {
  if (diff.length <= max) return diff;
  const cut = diff.lastIndexOf('\n', max);
  const head = cut > 0 ? diff.slice(0, cut) : diff.slice(0, max);
  return `${head}\n[truncated: ${diff.length - head.length} more bytes]`;
}

// commitBlock: one commit's context for the agent: SHA, message, name-status
// table and a bounded `git show` diff.
function commitBlock(sha: string, changes: Change[]): string {
  const diff = git(['show', '--format=', '--no-color', sha]);
  return [
    `commit ${sha}`,
    'message:',
    git(['log', '-1', '--format=%B', sha]),
    'changes:',
    changeTable(changes),
    'diff:',
    truncateDiff(diff, COMMIT_BLOCK_MAX),
  ].join('\n');
}

// inputInfo: per-commit context, oldest first.
function inputInfo(range: Range): CommitInfo[] {
  return range.parentRows.map((row) => ({
    sha: row.sha,
    message: git(['log', '-1', '--format=%B', row.sha]),
    changes: changesOf(row.sha),
  }));
}

// writeContext: repair round input — previous candidate, validation errors, and
// the full commit context so a retry need not re-read anything.
function writeContext(path: string, raw: string, errors: string, input: CommitInfo[]): string {
  writeFileSync(path,
    `Previous candidate:\n${raw}\n\nValidation errors:\n${errors}\n\n`
    + `Commits:\n${input.map((c) => commitBlock(c.sha, c.changes)).join('\n\n')}\n`);
  return path;
}

// decidePlan: one pi call + bounded repair rounds; coverage/rename validity is
// the only gate (no lint in the squasher).
function decidePlan(
  range: Range,
  input: CommitInfo[],
  opts: SquashOpts,
  ctxFile: string,
): SquashPlan {
  const start7 = range.parentRows[0].sha.slice(0, 7);
  const end7 = range.sha.slice(0, 7);
  const context = input.map((c) => commitBlock(c.sha, c.changes)).join('\n\n');
  return repairLoop<SquashPlan>(({ round, candidate, errors }) => {
    const ctx = round === 1
      ? ''
      : ` Repair context: ${writeContext(ctxFile, candidate, errors, input)}`;
    const raw = stripFences(runPi(
      `Squash/reorder plan for range ${start7}..${end7}.${ctx}\n\n${context}`,
      { prompt: assetPath(PROMPT), model: opts.model, thinking: opts.thinking },
    ));
    const parsed = parsePlanStrict(raw);
    if (!parsed.ok) return { ok: false, errors: parsed.errors, candidate: raw };
    const errs = validatePlan(parsed.plan, input);
    if (errs.length) return { ok: false, errors: errs.join('\n'), candidate: raw };
    return { ok: true, value: parsed.plan };
  }, MAX_ROUNDS, (round, errors) => {
    process.stderr.write(`${NAME}: invalid plan (round ${round}/${MAX_ROUNDS}), retrying\n`);
    process.stderr.write(`${NAME}: ${errors}\n`);
  });
}

// sourceOf: the input commit a group entry names (full SHA or unique prefix).
function sourceOf(entry: string, input: CommitInfo[]): CommitInfo {
  const exact = input.find((c) => c.sha === entry);
  if (exact) return exact;
  const prefixed = input.filter((c) => entry.length >= 4 && c.sha.startsWith(entry));
  if (prefixed.length !== 1) throw new CodedError(`internal error: ambiguous SHA ${entry}`);
  return prefixed[0];
}

// groupSources: one output group's sources in input order (oldest first).
function groupSources(group: string[], input: CommitInfo[]): CommitInfo[] {
  const order = new Map(input.map((c, i) => [c.sha, i]));
  const sources = group.map((entry) => sourceOf(entry, input));
  return sources.sort((a, b) => order.get(a.sha)! - order.get(b.sha)!);
}

// groupIdentity: author from the earliest source, committer from the latest.
function groupIdentity(sources: CommitInfo[]): Identity {
  const first = identityOf(sources[0].sha);
  const last = identityOf(sources.at(-1)!.sha);
  return { an: first.an, ae: first.ae, ad: first.ad, cn: last.cn, ce: last.ce, cd: last.cd };
}

// buildChain: replay the plan oldest-group-first. Each output commit's tree is
// the tree of its latest source commit; parent = previous output commit.
function buildChain(
  plan: SquashPlan,
  input: CommitInfo[],
  parentFrom: string,
): Array<{ original: string[]; new: string }> {
  let parent = parentFrom;
  const out: Array<{ original: string[]; new: string }> = [];
  for (const group of plan.commits) {
    const sources = groupSources(group, input);
    const latest = sources.at(-1)!;
    const message = sources.length === 1 ? latest.message : 'wip';
    const sha = commitTree(treeOf(latest.sha), parent, message, groupIdentity(sources));
    out.push({ original: sources.map((s) => s.sha), new: sha });
    parent = sha;
  }
  return out;
}

function report(
  branch: string,
  endSha: string,
  commits: Array<{ original: string[]; new: string }>,
): void {
  process.stdout.write(`branch: ${branch}\n`);
  for (const c of commits) {
    const olds = c.original.map((s) => s.slice(0, 7)).join(' ');
    const ann = c.original.length > 1 ? ` (${c.original.length}→1)` : '';
    process.stdout.write(`  ${olds} → ${c.new.slice(0, 7)}${ann}\n`);
  }
  process.stdout.write(`verify: git diff ${endSha}..${branch} (must be empty)\n`);
  process.stdout.write(`review: git log --oneline ${endSha}..${branch}\n`);
}

// runSquash: in-process entry point (used by commit-rebase.ts as well).
export function runSquash(opts: SquashOpts): SquashResult {
  preflight();
  const range = opts.range;
  const endSha = range.sha;
  const input = inputInfo(range);
  const ctxDir = mkdtempSync(join(tmpdir(), 'commit-squash-'));
  const ctxFile = join(ctxDir, 'context.txt');
  try {
    const plan = input.length === 1
      ? { commits: [[input[0].sha]] }
      : decidePlan(range, input, opts, ctxFile);
    const commits = buildChain(plan, input, baseOf(range));
    const first = range.parentRows[0].sha.slice(0, 7);
    const branch = opts.branch ?? `squash/${first}-${endSha.slice(0, 7)}`;
    const tip = commits.at(-1)!.new;
    git(['branch', '-f', branch, tip]);
    if (!treeDiffEmpty(endSha, branch)) {
      throw new CodedError(`internal error: ${branch} tree differs from ${endSha}`);
    }
    git(['checkout', branch]);
    report(branch, endSha, commits);
    return { branch, commits };
  } finally {
    rmSync(ctxDir, { recursive: true, force: true });
  }
}

// usage: squash CLI has no -v (diffs are always shown to the agent).
function squashUsage(): string {
  return `usage: ${NAME} --model <pattern> [--thinking <level>] <START> [END]`;
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) throw new CodedError(squashUsage(), 2);
  if (argv.includes('-v') || argv.includes('--verbose')) {
    throw new CodedError('unknown flag: -v (diffs are always shown)', 2);
  }
  const args = parseArgs(NAME, argv);
  preflight();
  const range = resolveRange(args.start, args.end || 'HEAD');
  runSquash({ model: args.model, thinking: args.thinking, range });
}

// cli: only when executed directly; importing this module must not run main().
if (process.argv[1]?.endsWith('commit-squash.ts') || process.argv[1]?.endsWith('commit-squash.js')) {
  let exitCode = 0;
  try {
    main();
  } catch (e) {
    if (!(e instanceof CodedError)) throw e;
    process.stderr.write(`${NAME}: ${e.message}\n`);
    exitCode = e.code;
  }
  process.exit(exitCode);
}
