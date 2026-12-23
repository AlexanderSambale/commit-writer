#!/usr/bin/env node
// Split commits in a range into atomic commits (one logical change per commit)
// via a noninteractive pi agent. File-level partition only; no message
// rewriting (new split groups are literally `wip`, kept commits keep their
// original message verbatim). No lint runs here.
//
// History is rebuilt with `git commit-tree` plumbing on a new branch
// `split/<start7>-<end7>`. Original branches are untouched; HEAD is checked
// out to the produced branch.
//
// Usage: commit-splitter.ts --model <pattern> [--thinking <level>] [-v] <START> [END]
// Range is INCLUSIVE of START. A single hash means `SHA^..HEAD`.

import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseArgs, usageLine } from './lib/args.ts';
import { assetPath } from './lib/paths.ts';
import { parsePlan, defaultGroups, unitsFromChanges } from './lib/split.ts';
import type { Change } from './lib/git.ts';
import type { SplitUnit } from './lib/split.ts';
import { groupTree } from './lib/pipeline.ts';
import {
  CodedError, changesOf, commitTree, git, hasCommand, identityOf, repoRoot, treeDiffEmpty,
  treeOf,
} from './lib/git.ts';
import { repairLoop, runPi, stripFences } from './lib/generate.ts';
import { baseOf, resolveRange } from './lib/range.ts';
import type { Range } from './lib/range.ts';

const NAME = 'commit-splitter';
const PROMPT = 'system-prompts/commit-split.md';

export interface SplitterOpts {
  model: string;
  thinking?: string;
  verbose?: boolean;
  range: Range;
}

export interface SplitterResult {
  branch: string;
  commits: Array<{ original: string; new: string[] }>;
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

// bucketHint: deterministic default grouping shown to the model, so the
// markdown bucket is never folded into code without a reason.
function bucketHint(units: SplitUnit[]): string {
  const groups = defaultGroups(units);
  if (groups.length < 2) return 'none';
  return groups.map((g, i) => `group ${i}: ${g.map((u) => u.label).join(', ')}`).join('; ');
}

// decidePlan: one pi call + bounded repair rounds; partition validity is the
// only gate (no lint in the splitter).
function decidePlan(
  hash: string,
  changes: Change[],
  opts: SplitterOpts,
  ctxFile: string,
): string[][] {
  const units = unitsFromChanges(changes);
  const table = changeTable(changes);
  const hint = bucketHint(units);
  return repairLoop<string[][]>(({ round, candidate, errors }) => {
    const context = round === 1 ? 'none' : writeContext(ctxFile, candidate, errors, table);
    const raw = stripFences(runPi(
      `Split decision for commit ${hash}. Default buckets: ${hint}. Repair context: ${context}`,
      { prompt: assetPath(PROMPT), model: opts.model, thinking: opts.thinking, tools: 'read,bash' },
    ));
    try {
      return { ok: true, value: parsePlan(raw, units).groups };
    } catch (e) {
      return { ok: false, errors: (e as Error).message, candidate: raw };
    }
  }, 3, (round, errors) => {
    process.stderr.write(`${NAME}: ${hash} invalid decision (round ${round}/3), retrying\n`);
    if (opts.verbose) process.stderr.write(`${NAME}: ${errors}\n`);
  });
}

// writeContext: repair round input — previous candidate, validation errors, and
// the change table (so a retry need not re-read the diff).
function writeContext(path: string, candidate: string, errors: string, table: string): string {
  writeFileSync(path,
    `Previous candidate:\n${candidate}\n\nValidation errors:\n${errors}\n\n`
    + `Changes:\n${table}\n`);
  return path;
}

// rebuild: commits -> new shas per original commit, oldest first.
// Kept: same tree + original message verbatim. Split: one commit per group,
// tree = parent tree + group blobs from the original commit, message `wip`.
// verbose: one progress line per commit (split or skip) on stderr.
function rebuild(
  range: Range,
  plans: Array<string[][]>,
  verbose: boolean | undefined,
): Array<{ original: string; new: string[] }> {
  let parent = baseOf(range);
  const out: Array<{ original: string; new: string[] }> = [];
  for (const [i, row] of range.parentRows.entries()) {
    const id = identityOf(row.sha);
    const groups = plans[i];
    const kept = groups.length === 0 || groups.length === 1;
    const shas: string[] = [];
    if (kept) {
      if (verbose) process.stderr.write(`${NAME}: skip ${row.sha.slice(0, 7)} (kept as-is)\n`);
      const sha = commitTree(treeOf(row.sha), parent, originalMessage(row.sha), id);
      shas.push(sha);
      parent = sha;
    } else {
      if (verbose) process.stderr.write(`${NAME}: split ${row.sha.slice(0, 7)} → ${groups.length} commits\n`);
      for (const files of groups) {
        const tree = groupTree(row.sha, parent, files);
        const sha = commitTree(tree, parent, 'wip', id);
        shas.push(sha);
        parent = sha;
      }
    }
    out.push({ original: row.sha, new: shas });
  }
  return out;
}

function originalMessage(sha: string): string {
  return git(['log', '-1', '--format=%B', sha]);
}

function report(
  branch: string,
  endSha: string,
  commits: Array<{ original: string; new: string[] }>,
  kept: string[],
): void {
  process.stdout.write(`branch: ${branch}\n`);
  for (const c of commits) {
    const list = c.new.map((s) => s.slice(0, 7)).join(' ');
    const ann = c.new.length > 1 ? ` (1→${c.new.length})` : '';
    process.stdout.write(`  ${c.original.slice(0, 7)} → ${list}${ann}\n`);
  }
  if (kept.length) {
    process.stdout.write(`kept commits (message verbatim): ${kept.map((s) => s.slice(0, 7)).join(' ')}\n`);
    process.stdout.write('note: kept messages may be non-conventional; run commit-writer.ts to normalize\n');
  }
  process.stdout.write(`verify: git diff ${endSha}..${branch} (must be empty)\n`);
  process.stdout.write(`review: git log --oneline ${endSha}..${branch}\n`);
}

// runSplitter: in-process entry point (used by commit-rebase.ts as well).
export function runSplitter(opts: SplitterOpts): SplitterResult {
  preflight();
  const range = opts.range;
  const endSha = range.sha;
  const ctxDir = mkdtempSync(join(tmpdir(), 'commit-splitter-'));
  const ctxFile = join(ctxDir, 'context.txt');
  try {
    const plans: Array<string[][]> = [];
    for (const row of range.parentRows) {
      plans.push(decidePlan(row.sha, changesOf(row.sha), opts, ctxFile));
    }
    const commits = rebuild(range, plans, opts.verbose);
    const first = range.parentRows[0].sha.slice(0, 7);
    const last = endSha.slice(0, 7);
    const branch = `split/${first}-${last}`;
    const tip = commits[commits.length - 1].new.slice(-1)[0];
    git(['branch', '-f', branch, tip]);
    if (!treeDiffEmpty(endSha, branch)) {
      throw new CodedError(`internal error: ${branch} tree differs from ${endSha}`);
    }
    git(['checkout', branch]);
    const kept = commits.filter((c) => c.new.length === 1).map((c) => c.original);
    report(branch, endSha, commits, kept);
    return { branch, commits };
  } finally {
    rmSync(ctxDir, { recursive: true, force: true });
  }
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) throw new CodedError(usageLine(NAME), 2);
  const args = parseArgs(NAME, argv);
  preflight();
  const range = resolveRange(args.start, args.end || 'HEAD');
  runSplitter({ model: args.model, thinking: args.thinking, verbose: args.verbose, range });
}

// cli: only when executed directly; importing this module (wrapper, tests)
// must not run main() nor exit the process.
if (process.argv[1]?.endsWith('commit-splitter.ts') || process.argv[1]?.endsWith('commit-splitter.js')) {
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
