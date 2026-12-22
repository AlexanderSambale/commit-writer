#!/usr/bin/env node
// Wrapper: split commits into atomic commits, then rewrite every resulting
// message to conventional + gitmoji. All phases run in-process (no stdout
// parsing); each prints its own report, then a final summary.
//
// Produced branch: `rebase/<start7>-<end7>` (the intermediate `split/…` branch
// is left in place). Original branches are untouched.
//
// Squash/reorder is deliberately not part of this pipeline: the squasher's
// tree-preserving group-order constraint made it fail on real ranges several
// times over (see squash removal in git history).
//
// Usage: commit-rebase.ts --model <pattern> [--thinking <level>] [-v] <START> [END]
// Range is INCLUSIVE of START. A single hash means `SHA^..HEAD`.

import { parseArgs, usageLine } from './lib/args.ts';
import { CodedError } from './lib/git.ts';
import { rangeFromFirstLast, resolveRange } from './lib/range.ts';
import { runSplitter } from './commit-splitter.ts';
import { runSquash } from './commit-squash.ts';
import { runWriter } from './commit-writer.ts';
import type { WriterResult } from './commit-writer.ts';
import type { SplitterResult } from './commit-splitter.ts';
import type { SquashResult } from './commit-squash.ts';

const NAME = 'commit-rebase';

export interface RebaseOpts {
  model: string;
  thinking?: string;
  verbose?: boolean;
  start: string;
  end: string;
}

export interface RebaseResult {
  branch: string;
  split: SplitterResult;
  squash: SquashResult;
  write: WriterResult;
}

// firstLast: the range endpoint shas across the splitter's output.
function splitFirstLast(split: SplitterResult): { first: string; last: string } {
  const first = split.commits[0].new[0];
  const last = split.commits.at(-1)!.new.at(-1)!;
  return { first, last };
}

// squashFirstLast: the range endpoint shas across the squasher's output.
function squashFirstLast(squash: SquashResult): { first: string; last: string } {
  return { first: squash.commits[0].new, last: squash.commits.at(-1)!.new };
}

// runRebase: splitter -> squash -> writer -> rename final ref to
// rebase/<start7>-<end7>.
export function runRebase(opts: RebaseOpts): RebaseResult {
  const range = resolveRange(opts.start, opts.end);
  const start7 = range.parentRows[0].sha.slice(0, 7);
  const end7 = range.sha.slice(0, 7);
  const branch = `rebase/${start7}-${end7}`;

  const split = runSplitter({
    model: opts.model, thinking: opts.thinking, verbose: opts.verbose, range,
  });
  const sq = splitFirstLast(split);
  const squash = runSquash({
    model: opts.model,
    thinking: opts.thinking,
    range: rangeFromFirstLast(sq.first, sq.last),
  });
  const wr = squashFirstLast(squash);
  const write = runWriter({
    model: opts.model,
    thinking: opts.thinking,
    verbose: opts.verbose,
    range: rangeFromFirstLast(wr.first, wr.last),
    branch,
  });
  const rewritten = squash.commits.length;
  process.stdout.write(`summary: ${branch} = ${range.parentRows.length} original → `
    + `${squash.commits.reduce((n, c) => n + c.original.length, 0)} split commits → `
    + `${rewritten} rewritten\n`);
  process.stdout.write(`verify: git diff ${range.sha}..${branch} (must be empty)\n`);
  process.stdout.write(`intermediate: ${split.branch} (left in place)\n`);
  process.stdout.write(`intermediate: ${squash.branch} (left in place)\n`);
  return { branch, split, squash, write };
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) throw new CodedError(usageLine(NAME), 2);
  const args = parseArgs(NAME, argv);
  runRebase({ model: args.model, thinking: args.thinking, verbose: args.verbose,
    start: args.start, end: args.end || 'HEAD' });
}

// cli: only when executed directly; importing this module must not run main().
if (process.argv[1]?.endsWith('commit-rebase.ts')) {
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
