// Shared CLI flag parsing for the commit scripts (identical flag surface).

import { CodedError } from './git.ts';

export interface CliArgs {
  model: string;
  thinking: string;
  verbose: boolean;
  start: string;
  end: string;
}

const USAGE_TAIL = '--model <pattern> [--thinking <level>] [-v] <START> [END]';

export function usageLine(name: string): string {
  return `usage: ${name} ${USAGE_TAIL}`;
}

function usage(name: string): never {
  throw new CodedError(usageLine(name), 2);
}

// parseArgs: --model/--thinking/--verbose plus 1-2 positionals.
export function parseArgs(name: string, argv: string[]): CliArgs {
  const out: CliArgs = { model: '', thinking: '', verbose: false, start: '', end: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model' || a === '--thinking') {
      const value = argv[++i];
      if (value === undefined) throw new CodedError(`${a} needs a value`, 2);
      if (a === '--model') out.model = value;
      else out.thinking = value;
    } else if (a === '-v' || a === '--verbose') {
      out.verbose = true;
    } else if (a === '-h' || a === '--help') {
      usage(name);
    } else if (a.startsWith('--')) {
      usage(name);
    } else if (!out.start) {
      out.start = a;
    } else if (out.end) {
      usage(name);
    } else {
      out.end = a;
    }
  }
  if (!out.model) throw new CodedError('--model is required', 2);
  if (!out.start) usage(name);
  return out;
}
