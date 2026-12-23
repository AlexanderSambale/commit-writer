#!/usr/bin/env node
// Wrapper: split commits into atomic commits, then rewrite every resulting
// message to conventional + gitmoji. All phases run in-process (no stdout
// parsing); each prints its own report, then a final summary.
//
// Produced branch: `rebase/<start7>-<end7>` (the intermediate `split/…` branch
// is left in place). Original branches are untouched.
//
// Squash/reorder is deliberately not part of this pipeline.
//
// Usage: commit-rebase.ts --model <pattern> [--thinking <level>] [-v] <START> [END]
// Range is INCLUSIVE of START. A single hash means `SHA^..HEAD`.

import { parseArgs, usageLine } from './lib/args.ts';
import { CodedError } from './lib/git.ts';
import { rangeFromFirstLast, resolveRange, suffixOf } from './lib/range.ts';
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
  // number of commits after END that were replayed verbatim onto the branch
  suffixCount: number;
}

// firstLast: the range endpoint shas across the splitter's output.
function splitFirstLast(split: SplitterResult): { first: string; last: string } {
  const first = split.commits[0].new[0];
  const last = split.commits.at(-1)!.new.at(-1)!;
  return { first, last };
}

// runRebase: splitter -> writer -> rename final ref to rebase/<start7>-<end7>.
export function runRebase(opts: RebaseOpts): RebaseResult {
  const range = resolveRange(opts.start, opts.end);
  const start7 = range.parentRows[0].sha.slice(0, 7);
  const end7 = range.sha.slice(0, 7);
  const branch = `rebase/${start7}-${end7}`;
  // the tail after END is NOT rewritten; record it now, before the splitter
  // moves HEAD, so the produced branch keeps the original commits alive.
  const suffix = suffixOf(range, 'HEAD');

  const split = runSplitter({
    model: opts.model, thinking: opts.thinking, verbose: opts.verbose, range,
  });
  const sl = splitFirstLast(split);
  const write = runWriter({
    model: opts.model,
    thinking: opts.thinking,
    verbose: opts.verbose,
    range: rangeFromFirstLast(sl.first, sl.last),
    branch,
    suffix,
  });
  const rewritten = write.commits.length;
  process.stdout.write(`summary: ${branch} = ${range.parentRows.length} original → `
    + `${rewritten} split commits → ${rewritten} rewritten`
    + ` (+${suffix.length} suffix kept)\n`);
  process.stdout.write(`verify: git diff ${range.sha}..${branch} (must be empty)\n`);
  process.stdout.write(`intermediate: ${split.branch} (left in place)\n`);
  return { branch, split, write, suffixCount: suffix.length };
}

function main(): void {
  const argv = process.argv.slice(2);
  if (argv.includes('-h') || argv.includes('--help')) throw new CodedError(usageLine(NAME), 2);
  const args = parseArgs(NAME, argv);
  runRebase({ model: args.model, thinking: args.thinking, verbose: args.verbose,
    start: args.start, end: args.end || 'HEAD' });
}

// cli: only when executed directly; importing this module must not run main().
if (process.argv[1]?.endsWith('commit-rebase.ts') || process.argv[1]?.endsWith('commit-rebase.js')) {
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
