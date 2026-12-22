#!/usr/bin/env node
// Wrapper: split commits into atomic commits, then rewrite every resulting
// message to conventional + gitmoji. Both phases run in-process (no stdout
// parsing); each prints its own report, then a final summary.
//
// Produced branch: `rebase/<start7>-<end7>` (the splitter's `split/…` branch
// is left in place). Original branches are untouched.
//
// Usage: commit-rebase.ts --model <pattern> [--thinking <level>] [-v] <START> [END]
// Range is INCLUSIVE of START. A single hash means `SHA^..HEAD`.

import { parseArgs, usageLine } from './lib/args.ts';
import { CodedError } from './lib/git.ts';
import { rangeFromFirstLast, resolveRange } from './lib/range.ts';
import { runSplitter } from './commit-splitter.ts';
import { runWriter } from './commit-writer.ts';
import type { WriterResult } from './commit-writer.ts';
import type { SplitterResult } from './commit-splitter.ts';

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
  write: WriterResult;
}

// firstLast: the written range endpoint shas across the split output.
function firstLast(split: SplitterResult): { first: string; last: string } {
  const first = split.commits[0].new[0];
  const last = split.commits[split.commits.length - 1].new.slice(-1)[0];
  return { first, last };
}

// runRebase: splitter -> writer -> rename final ref to rebase/<start7>-<end7>.
export function runRebase(opts: RebaseOpts): RebaseResult {
  const range = resolveRange(opts.start, opts.end);
  const start7 = range.parentRows[0].sha.slice(0, 7);
  const end7 = range.sha.slice(0, 7);

  const split = runSplitter({
    model: opts.model, thinking: opts.thinking, verbose: opts.verbose, range,
  });
  const { first, last } = firstLast(split);
  const write = runWriter({
    model: opts.model,
    thinking: opts.thinking,
    verbose: opts.verbose,
    range: rangeFromFirstLast(first, last),
    branch: `rebase/${start7}-${end7}`,
  });
  const branch = `rebase/${start7}-${end7}`;
  process.stdout.write(`summary: ${branch} = ${split.commits.length} original → `
    + `${split.commits.reduce((n, c) => n + c.new.length, 0)} split commits, `
    + `${range.parentRows.length} rewritten\n`);
  process.stdout.write(`verify: git diff ${range.sha}..${branch} (must be empty)\n`);
  process.stdout.write(`intermediate: ${split.branch} (left in place)\n`);
  return { branch, split, write };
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
