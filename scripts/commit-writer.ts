#!/usr/bin/env node
// Rewrite commit messages in a range to `type(scope)?: :gitmoji: subject`
// (conventional commits) via a noninteractive pi agent. The gitmoji is not
// asked for: gitmoji-insert.ts places it by rules after generation.
// TypeScript port of the original commit-writer.sh; run with node >= 22.6
// (native type stripping, no build step): node commit-writer.ts ...
//
// History is rebuilt with `git commit-tree` plumbing on a new branch
// `rewrite/<start7>-<end7>`. The original branch and working tree are never
// touched.
//
// Usage: commit-writer.ts --model <pattern> [--thinking <level>] <START> [END]
// Rewrites the commits in <START>..<END> (START exclusive, END inclusive).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync, accessSync, constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { insertGitmoji } from './gitmoji-insert.ts';

// Minimal ambient declarations (no @types/node in this repo; node strips types at runtime).
declare const process: {
  argv: string[];
  env: Record<string, string | undefined> & NodeJS.ProcessEnv;
  stdout: { write(s: string): void };
  stderr: { write(s: string): void };
  exit(code?: number): never;
  execPath: string;
};
declare module 'node:child_process' {
  interface SpawnOptions {
    input?: string;
    encoding?: 'utf8';
    env?: Record<string, string | undefined>;
    cwd?: string;
  }
  interface SpawnResult {
    status: number | null;
    stdout: string;
    stderr: string;
  }
  export function spawnSync(
    command: string,
    args: readonly string[],
    options?: SpawnOptions,
  ): SpawnResult;
}
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function mkdtempSync(prefix: string): string;
  export function writeFileSync(path: string, data: string): void;
  export function rmSync(path: string, opts?: { recursive?: boolean; force?: boolean }): void;
  export function accessSync(path: string, mode: number): void;
  export const constants: { X_OK: number };
}
declare module 'node:os' {
  export function tmpdir(): string;
}
declare module 'node:path' {
  export function join(...parts: string[]): string;
}

class WriterError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}
const die = (msg: string, code = 1): never => {
  throw new WriterError(msg, code);
};
const usage = (): never =>
  die(
    'usage: commit-writer.ts --model <pattern> [--thinking <level>] [--verbose] <START> [END]',
    2,
  );

function hasCommand(cmd: string): boolean {
  for (const dir of (process.env.PATH ?? '').split(':')) {
    if (!dir) continue;
    try {
      accessSync(join(dir, cmd), constants.X_OK);
      return true;
    } catch {
      // keep scanning PATH
    }
  }
  return false;
}

// git helper: run, require success, return stdout (trimmed).
function git(args: string[], opts: { input?: string } = {}): string {
  const r = spawnSync('git', args, { encoding: 'utf8', ...opts });
  if (r.status !== 0) die(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

function main(): void {
  // --- args ---
  let model = '';
  let thinking = '';
  let verbose = false;
  let start = '';
  let end = '';
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model' || a === '--thinking') {
      const value = argv[++i];
      if (value === undefined) die(`${a} needs a value`);
      if (a === '--model') model = value;
      else thinking = value;
    } else if (a === '-v' || a === '--verbose') {
      verbose = true;
    } else if (a === '-h' || a === '--help') {
      usage();
    } else if (a.startsWith('--')) {
      usage();
    } else if (!start) {
      start = a;
    } else if (end) {
      usage();
    } else {
      end = a;
    }
  }
  if (!model) die('--model is required');
  if (!start) usage();
  end = end || 'HEAD';

  // --- preflight ---
  if (!hasCommand('pi')) die('pi not found on PATH');
  if (!hasCommand('node')) die('node not found on PATH');
  if (!hasCommand('git')) die('git not found on PATH');
  const root = git(['rev-parse', '--show-toplevel']);
  process.chdir(root);

  const systemPrompt = 'system-prompts/commit-rewrite.md';
  if (!existsSync(systemPrompt)) die(`system prompt missing: ${systemPrompt}`);
  if (!existsSync('scripts/commitlint.config.ts')) die('scripts/commitlint.config.ts missing');

  // Preflight lint tools; npx fetches @commitlint/cli once, then it is cached.
  const pre = spawnSync('npx', ['-y', '@commitlint/cli@21', '--version']);
  if (pre.status !== 0) die('@commitlint/cli unavailable via npx');

  if (
    spawnSync('git', ['merge-base', '--is-ancestor', start, end]).status !== 0
  ) {
    die('START is not an ancestor of END');
  }
  const startSha = git(['rev-parse', start]);
  const endSha = git(['rev-parse', end]);

  // Enumerate range, oldest first. Standard git range: START exclusive, END inclusive.
  const range = `${startSha}..${endSha}`;
  const commits = git(['rev-list', '--reverse', range]).split('\n').filter(Boolean);
  if (commits.length === 0) die('range is empty');

  const changedFiles = new Map<string, string[]>();
  for (const c of commits) {
    // rev-list --parents -n 1: <commit> <parent...> — more than 2 words = merge.
    if (git(['rev-list', '--parents', '-n', '1', c]).split(/\s+/).length > 2) {
      die(`linear history required: merge commit ${c} in range`);
    }
    changedFiles.set(c, git(['show', '--name-only', '--format=', '--no-renames', c])
      .split('\n').filter(Boolean));
  }

  const ctxDir = mkdtempSync(join(tmpdir(), 'commit-writer-'));
  const ctxFile = join(ctxDir, 'context.txt');

  // lintCheck: run commitlint on a message; return its errors.
  function lintCheck(msg: string): { ok: true } | { ok: false; errors: string } {
    const cl = spawnSync(
      'npx',
      ['-y', '@commitlint/cli@21', '--config', 'scripts/commitlint.config.ts'],
      { input: `${msg}\n`, encoding: 'utf8' },
    );
    if (cl.status !== 0) return { ok: false, errors: (cl.stdout + cl.stderr).trim() };
    return { ok: true };
  }

  // stripFences: drop surrounding ``` fence lines if the model added them.
  function stripFences(text: string): string {
    let out = text;
    if (out.startsWith('```')) {
      out = out.slice(3);
      const nl = out.indexOf('\n');
      if (nl >= 0) out = out.slice(nl + 1);
    }
    if (out.endsWith('\n```')) out = out.slice(0, -3);
    return out;
  }

  // pi round: round 1 passes "none"; later rounds pass the context file path.
  function pi(hash: string, context: string): string {
    const args = ['--print', '--model', model];
    if (thinking) args.push('--thinking', thinking);
    args.push('--tools', 'read,bash', '-ne', '--append-system-prompt', systemPrompt,
      `Rewrite the commit message for commit ${hash} and emphasize on why. Repair context: ${context}`);
    const r = spawnSync('pi', args, { encoding: 'utf8' });
    if (r.status !== 0) die(`pi failed for commit ${hash}: ${(r.stderr || r.stdout).trim()}`);
    return r.stdout;
  }

  const maxRounds = 3;
  const messages: string[] = [];
  for (const c of commits) {
    let msg = '';
    let errors = '';
    for (let round = 1; round <= maxRounds; round++) {
      if (round === 1) {
        msg = stripFences(pi(c, 'none'));
      } else {
        writeFileSync(ctxFile, `Previous candidate:\n${msg}\n\nLint errors:\n${errors}\n`);
        msg = stripFences(pi(c, ctxFile));
      }
      if (!msg) die(`empty generation for commit ${c} (round ${round})`);
      msg = insertGitmoji(msg, changedFiles.get(c) ?? []);
      const lint = lintCheck(msg);
      if (lint.ok) {
        messages.push(msg);
        break;
      }
      errors = lint.errors;
      if (verbose) {
        process.stderr.write(
          `commit-writer: ${c} candidate message:\n${msg}\nlint errors:\n${errors}`,
        );
      }
      if (round === maxRounds) {
        die(`commit ${c} failed lint after ${maxRounds} rounds:\n${errors}`);
      }
      process.stderr.write(
        `commit-writer: ${c} failed lint (round ${round}/${maxRounds}), retrying\n`,
      );
    }
  }

  // Build chain oldest -> first with plumbing; identity + dates preserved.
  let parent = startSha;
  const pairs: string[] = [];
  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    const tree = git(['rev-parse', `${c}^{tree}`]);
    const fields = git(['log', '-1', '--date=raw', '--format=%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd', c])
      .split('\x1f');
    const [an, ae, ad, cn, ce, cd] = fields;
    const r = spawnSync('git', ['commit-tree', tree, ...(parent ? ['-p', parent] : [])], {
      input: `${messages[i]}\n`,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: an,
        GIT_AUTHOR_EMAIL: ae,
        GIT_AUTHOR_DATE: ad,
        GIT_COMMITTER_NAME: cn,
        GIT_COMMITTER_EMAIL: ce,
        GIT_COMMITTER_DATE: cd,
      },
    });
    if (r.status !== 0) die(`git commit-tree failed for ${c}: ${r.stderr.trim()}`);
    const newSha = r.stdout.trim();
    pairs.push(`${c} ${newSha}`);
    parent = newSha;
  }

  const branch = `rewrite/${startSha.slice(0, 7)}-${endSha.slice(0, 7)}`;
  git(['branch', '-f', branch, parent]);

  if (spawnSync('git', ['diff', '--quiet', endSha, branch]).status !== 0) {
    die(`internal error: ${branch} tree differs from ${endSha}`);
  }

  git(['checkout', branch]);

  process.stdout.write(`branch: ${branch}\n`);
  for (const pair of pairs) process.stdout.write(`  ${pair}\n`);
  process.stdout.write(`verify: git diff ${endSha}..${branch} (must be empty)\n`);
  process.stdout.write(`review: git log --oneline ${endSha}..${branch}\n`);

  rmSync(ctxDir, { recursive: true, force: true });
}

let exitCode = 0;
try {
  main();
} catch (e) {
  if (!(e instanceof WriterError)) throw e;
  process.stderr.write(`commit-writer: ${e.message}\n`);
  exitCode = e.code;
}
process.exit(exitCode);