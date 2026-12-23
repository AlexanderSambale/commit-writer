#!/usr/bin/env node
// Delete scratch branches left behind by the commit scripts: split/, rewrite/,
// rebase/. The currently checked-out branch is always skipped.
//
// Usage: branch-cleanup.ts [--dry-run] [-v]

import { CodedError } from './lib/git.ts';
import { deleteBranch, planCleanup } from './lib/branch-cleanup.ts';

const NAME = 'branch-cleanup';

function parse(argv: string[]): { dryRun: boolean; verbose: boolean } {
  const out = { dryRun: false, verbose: false };
  for (const a of argv) {
    if (a === '--dry-run' || a === '-n') out.dryRun = true;
    else if (a === '-v' || a === '--verbose') out.verbose = true;
    else if (a === '-h' || a === '--help') {
      throw new CodedError(`usage: ${NAME} [--dry-run] [-v]`, 2);
    } else throw new CodedError(`unknown argument: ${a}`, 2);
  }
  return out;
}

function main(argv: string[]): number {
  const opts = parse(argv);
  const plan = planCleanup();
  if (plan.skipped.length && opts.verbose) {
    console.log(`skip current: ${plan.skipped.join(', ')}`);
  }
  if (!plan.toDelete.length) {
    console.log('nothing to clean');
    return 0;
  }
  for (const b of plan.toDelete) {
    if (opts.dryRun) console.log(`would delete: ${b}`);
    else {
      deleteBranch(b);
      console.log(`deleted: ${b}`);
    }
  }
  return 0;
}

// cli: only when executed directly; importing this module must not run main().
const invoked = process.argv[1] ?? '';
if (invoked.endsWith('branch-cleanup.ts') || invoked.endsWith('branch-cleanup.js')) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    const err = e as CodedError;
    console.error(err.message);
    process.exitCode = err.code ?? 1;
  }
}
