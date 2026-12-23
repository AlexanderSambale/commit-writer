#!/usr/bin/env node
// Rewrite commit messages in a range to `type(scope)?: :gitmoji: subject`
// (conventional commits) via a noninteractive pi agent. The gitmoji is not
// asked for: gitmoji-insert.ts places it by rules after generation.
// Run with node >= 22.6 (native type stripping, no build step).
//
// History is rebuilt with `git commit-tree` plumbing on a new branch
// `rewrite/<start7>-<end7>`. The original branch and working tree are never
// touched; HEAD is checked out to the produced branch at the end.
//
// Usage: commit-writer.ts --model <pattern> [--thinking <level>] [-v] <START> [END]
// Range is INCLUSIVE of START. A single hash means `SHA^..HEAD`.

import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { insertGitmoji } from './gitmoji-insert.ts';
import type { GitmojiChoice } from './gitmoji-insert.ts';
import { parseArgs, usageLine } from './lib/args.ts';
import {
  CodedError, changedFiles, commitTree, git, hasCommand, identityOf, repoRoot, treeDiffEmpty,
  treeOf,
} from './lib/git.ts';
import { lintCheck, lintMessage, lintToolAvailable } from './lib/lint.ts';
import { repairLoop, runPi, stripFences } from './lib/generate.ts';
import { baseOf, resolveRange } from './lib/range.ts';
import type { Range, RangeCommit } from './lib/range.ts';

const NAME = 'commit-writer';
const PROMPT = 'system-prompts/commit-rewrite.md';
const CONFIG = 'scripts/commitlint.config.ts';

export interface WriterOpts {
  model: string;
  thinking?: string;
  verbose?: boolean;
  range: Range;
  // optional override of the produced branch (wrapper renames afterwards)
  branch?: string;
  // commits after `range.sha`, replayed verbatim on top of the rewritten
  // chain so the produced branch keeps the original tail (wrapper handoff).
  suffix?: RangeCommit[];
}

export interface WriterResult {
  branch: string;
  commits: Array<{ original: string; new: string }>;
}

let preflighted = false;

// preflight: idempotent (main + runWriter may both call it).
function preflight(): void {
  if (preflighted) return;
  if (!hasCommand('pi')) throw new CodedError('pi not found on PATH');
  if (!hasCommand('node')) throw new CodedError('node not found on PATH');
  if (!hasCommand('git')) throw new CodedError('git not found on PATH');
  process.chdir(repoRoot());
  if (!existsSync(PROMPT)) throw new CodedError(`system prompt missing: ${PROMPT}`);
  if (!existsSync(CONFIG)) throw new CodedError(`${CONFIG} missing`);
  if (!lintToolAvailable()) throw new CodedError('@commitlint/cli unavailable via npx');
  preflighted = true;
}

// generateMessage: one commit, bounded repair rounds. Round 1 lints without the
// gitmoji rule (the emoji is inserted by rules after generation); a passing
// candidate gets the emoji inserted and is then fully linted. Full-lint
// failures feed back into the next repair round.
function generateMessage(
  hash: string,
  files: string[],
  opts: WriterOpts,
  ctxFile: string,
): string {
  return repairLoop<{ msg: string }>(({ round, candidate, errors }) => {
    const context = round === 1 ? 'none' : writeContext(ctxFile, candidate, errors);
    const raw = stripFences(runPi(
      `Rewrite the commit message for commit ${hash} and emphasize on why. Repair context: ${context}`,
      { prompt: PROMPT, model: opts.model, thinking: opts.thinking, tools: 'read,bash' },
    ));
    if (!raw) return { ok: false, errors: `empty generation (round ${round})`, candidate: '' };
    let handed = raw;
    const pre = lintMessage(raw, { gitmoji: false }, (candidate) => { handed = candidate; });
    if (!pre.ok) return { ok: false, errors: pre.errors, candidate: handed };
    const msg = insertGitmoji(handed, files, opts.verbose ? reportChoice(hash) : undefined);
    const full = lintCheck(msg, { gitmoji: true });
    if (!full.ok) return { ok: false, errors: full.errors, candidate: raw };
    if (opts.verbose) process.stdout.write(`${msg}\n`);
    return { ok: true, value: { msg } };
  }, 3, (round, errors) => {
    process.stderr.write(`${NAME}: ${hash} failed lint (round ${round}/3), retrying\n`);
    if (opts.verbose) process.stderr.write(`${NAME}: ${errors}\n`);
  }).msg;
}

// reportChoice: -v diagnostic — the chosen gitmoji plus the top-3 scoreboard,
// so a surprising pick can be traced to its signal. The winner is marked with
// '*' because a near-tie inside THRESHOLD_MARGIN can outrank a higher score.
// On `default` the board is padded with unscored codes at score 0, so only
// scored near-misses are listed: a zero is a sentinel, not a measurement, and
// printing it beside a real score reads as a ranking that never happened.
const INVISIBLE = '__invisible__';

function reportChoice(hash: string): (c: GitmojiChoice) => void {
  return (choice) => {
    const scored = choice.candidates.filter((c) => c.score > 0);
    const shown = choice.reason === 'default' ? scored : choice.candidates;
    const top = shown
      .map((c, i) => `${i === 0 && c.code === choice.code ? '*' : ''}:${c.code}: ${c.score}`)
      .join(', ');
    const suffix = choice.reason === 'default'
      ? ` — no candidate cleared threshold; scored: ${top || 'none'}`
      : ` — ${top}`;
    process.stderr.write(`${NAME}: ${hash} gitmoji :${choice.code}: (${choice.reason})`
      + `${suffix}\n`);
  };
}

function writeContext(path: string, candidate: string, errors: string): string {
  writeFileSync(path, `Previous candidate:\n${candidate}\n\nLint errors:\n${errors}\n`);
  return path;
}

// rebuildChain: commits -> new shas, oldest first. Trees/messages/identity kept.
export function rebuildChain(
  range: Range,
  messages: string[],
): string[] {
  let parent = baseOf(range);
  const out: string[] = [];
  for (const [i, row] of range.parentRows.entries()) {
    const tree = git(['rev-parse', `${row.sha}^{tree}`]);
    const sha = commitTree(tree, parent, messages[i], identityOf(row.sha));
    out.push(sha);
    parent = sha;
  }
  return out;
}

// replaySuffix: re-create the commits after the range onto the rewritten tip,
// preserving tree, message and identity verbatim (no rewriting of the tail).
function replaySuffix(suffix: RangeCommit[], parent: string): string[] {
  let p = parent;
  const out: string[] = [];
  for (const row of suffix) {
    const message = git(['log', '-1', '--format=%B', row.sha]);
    const sha = commitTree(treeOf(row.sha), p, message, identityOf(row.sha));
    out.push(sha);
    p = sha;
  }
  return out;
}

function report(
  branch: string,
  endSha: string,
  pairs: Array<{ original: string; new: string }>,
  tipBase: string,
): void {
  process.stdout.write(`branch: ${branch}\n`);
  for (const p of pairs) process.stdout.write(`  ${p.original} ${p.new}\n`);
  process.stdout.write(`verify: git diff ${endSha}..${tipBase} (must be empty)\n`);
  process.stdout.write(`review: git log --oneline ${endSha}..${branch}\n`);
}

// runWriter: in-process entry point (used by commit-rebase.ts as well).
export function runWriter(opts: WriterOpts): WriterResult {
  preflight();
  const range = opts.range;
  const endSha = range.sha;
  const ctxDir = mkdtempSync(join(tmpdir(), 'commit-writer-'));
  const ctxFile = join(ctxDir, 'context.txt');
  try {
    const messages: string[] = [];
    for (const row of range.parentRows) {
      messages.push(generateMessage(row.sha, changedFiles(row.sha), opts, ctxFile));
    }
    const newShas = rebuildChain(range, messages);
    const suffix = opts.suffix ?? [];
    const tail = replaySuffix(suffix, newShas[newShas.length - 1]);
    const tip = tail.length ? tail[tail.length - 1] : newShas[newShas.length - 1];
    const first = range.parentRows[0].sha.slice(0, 7);
    const branch = opts.branch ?? `rewrite/${first}-${endSha.slice(0, 7)}`;
    git(['branch', '-f', branch, tip]);
    // verify against the branch tip the chain was built from: with a suffix
    // the meaningful invariant is that the rewritten range still matches END.
    if (!treeDiffEmpty(endSha, newShas[newShas.length - 1])) {
      throw new CodedError(`internal error: ${branch} tree differs from ${endSha}`);
    }
    if (tail.length && !treeDiffEmpty(suffix[suffix.length - 1].sha, tip)) {
      throw new CodedError(`internal error: ${branch} suffix tree differs`);
    }
    git(['checkout', branch]);
    const pairs = range.parentRows.map((r, i) => ({ original: r.sha, new: newShas[i] }));
    // the verify line names the rewritten-range tip: with a suffix the branch
    // tip is the original tail, which differs from END by construction.
    report(branch, endSha, pairs, newShas[newShas.length - 1]);
    return { branch, commits: pairs };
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
  runWriter({ model: args.model, thinking: args.thinking, verbose: args.verbose, range });
}

// cli: only when executed directly; importing this module (wrapper, tests)
// must not run main() nor exit the process.
if (process.argv[1]?.endsWith('commit-writer.ts')) {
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
