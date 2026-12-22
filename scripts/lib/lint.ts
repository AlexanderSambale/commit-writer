// commitlint gateway. One call per candidate message; no state.
// `gitmoji: false` sets COMMIT_LINT_NO_GITMOJI=1, which makes
// scripts/commitlint.config.ts skip only the `gitmoji-shape` rule.

import { run } from './git.ts';

export type LintResult = { ok: true } | { ok: false; errors: string };

export interface LintOpts {
  gitmoji: boolean;
  config?: string;
}

const DEFAULT_CONFIG = 'scripts/commitlint.config.ts';
const CLI = ['-y', '@commitlint/cli@21'];

export function lintCheck(msg: string, opts: LintOpts): LintResult {
  const env = { ...process.env };
  if (!opts.gitmoji) env.COMMIT_LINT_NO_GITMOJI = '1';
  const cl = run(
    'npx',
    [...CLI, '--config', opts.config ?? DEFAULT_CONFIG],
    { input: `${msg}\n`, env },
  );
  if (cl.status !== 0) return { ok: false, errors: (cl.stdout + cl.stderr).trim() };
  return { ok: true };
}

// lintToolAvailable: preflight that @commitlint/cli can be fetched.
export function lintToolAvailable(): boolean {
  return run('npx', [...CLI, '--version']).status === 0;
}
