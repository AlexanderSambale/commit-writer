// Process + git plumbing shared by the commit scripts.
// Every helper fails fast (throws CodedError) and returns trimmed stdout.

import { accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

export class CodedError extends Error {
  code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export interface SpawnOpts {
  input?: string;
  env?: Record<string, string | undefined>;
  cwd?: string;
  maxBuffer?: number;
}

// run: spawnSync wrapper returning status/stdout/stderr, never throwing.
// spawnSync can fail to spawn at all (ENOENT, E2BIG, signaled child); in that
// case status is null and stdout/stderr are undefined, so normalize both to
// '' and non-zero so callers can always `.trim()` the strings.
export function run(command: string, args: string[], opts: SpawnOpts = {}): SpawnResult {
  const r = spawnSync(command, args, { encoding: 'utf8', ...opts });
  return {
    status: r.status ?? 1,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  };
}

// gitRaw: run git, return { status, stdout, stderr } (for probes that may fail).
export function gitRaw(args: string[], opts: SpawnOpts = {}): SpawnResult {
  return run('git', args, opts);
}

// git: run git, require success, return trimmed stdout.
export function git(args: string[], opts: SpawnOpts = {}): string {
  const r = run('git', args, opts);
  if (r.status !== 0) {
    throw new CodedError(`git ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  return r.stdout.trim();
}

export function hasCommand(cmd: string): boolean {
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

export function repoRoot(): string {
  return git(['rev-parse', '--show-toplevel']);
}

// Change: one name-status row of a commit. Renames/copies keep both paths so a
// partition can treat the pair as one indivisible unit.
export interface Change {
  status: string; // 'A' | 'M' | 'D' | 'R' | 'C' | ...
  path: string; // destination (or the only path for non-renames)
  oldPath?: string; // source for renames and copies
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

// parentTreeArg: diff anchor for `sha`; an empty tree for a root commit.
function parentTreeArg(sha: string): string {
  return `${parentOf(sha) || EMPTY_TREE}`;
}

// parseNameStatus: `-z --name-status` bytes -> Change list.
// Rows are NUL-separated; rename/copy rows carry a second path token.
function parseNameStatus(raw: string): Change[] {
  const tokens = raw.split('\0').filter((t) => t.length > 0);
  const out: Change[] = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++];
    if (status.startsWith('R') || status.startsWith('C')) {
      out.push({ status, oldPath: tokens[i++], path: tokens[i++] });
    } else {
      out.push({ status, path: tokens[i++] });
    }
  }
  return out;
}

// changesOf: name-status rows of a commit, rename-aware (`-M`), root-safe.
export function changesOf(sha: string): Change[] {
  const raw = git([
    'diff-tree', '-r', '--no-commit-id', '--name-status', '-M', '-z',
    parentTreeArg(sha), sha,
  ]);
  return parseNameStatus(raw);
}

// changedFiles: paths touched by one commit (works for the root commit too).
// One entry per involved path: a rename contributes both source and target.
export function changedFiles(sha: string): string[] {
  return changesOf(sha).flatMap((c) => (c.oldPath ? [c.oldPath, c.path] : [c.path]));
}

// parentOf: single parent sha, or '' for a root commit.
export function parentOf(sha: string): string {
  const words = git(['rev-list', '--parents', '-n', '1', sha]).split(/\s+/);
  return words.length > 1 ? words[1] : '';
}

export function isMerge(sha: string): boolean {
  return git(['rev-list', '--parents', '-n', '1', sha]).split(/\s+/).length > 2;
}

export function revParse(ref: string): string {
  return git(['rev-parse', ref]);
}

export function treeOf(sha: string): string {
  return git(['rev-parse', `${sha}^{tree}`]);
}

export interface Identity {
  an: string;
  ae: string;
  ad: string;
  cn: string;
  ce: string;
  cd: string;
}

// identityOf: author/committer names, emails and raw dates of one commit.
export function identityOf(sha: string): Identity {
  const [an, ae, ad, cn, ce, cd] = git([
    'log', '-1', '--date=raw', '--format=%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd', sha,
  ]).split('\x1f');
  return { an, ae, ad, cn, ce, cd };
}

// identityEnv: env vars that replay an identity verbatim on commit-tree.
export function identityEnv(id: Identity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: id.an,
    GIT_AUTHOR_EMAIL: id.ae,
    GIT_AUTHOR_DATE: id.ad,
    GIT_COMMITTER_NAME: id.cn,
    GIT_COMMITTER_EMAIL: id.ce,
    GIT_COMMITTER_DATE: id.cd,
  };
}

// commitTree: create a commit object from tree + optional parent + message.
export function commitTree(tree: string, parent: string, message: string, id: Identity): string {
  const args = ['commit-tree', tree, ...(parent ? ['-p', parent] : [])];
  const r = run('git', args, {
    input: `${message}\n`,
    env: { ...process.env, ...identityEnv(id) },
  });
  if (r.status !== 0) throw new CodedError(`git commit-tree failed: ${r.stderr.trim()}`);
  return r.stdout.trim();
}

// treeDiffEmpty: true when two refs/objects have identical trees.
export function treeDiffEmpty(a: string, b: string): boolean {
  return gitRaw(['diff', '--quiet', a, b]).status === 0;
}

// filesWithModes: blob sha + mode for each path at a commit.
export interface TreeEntry {
  mode: string;
  sha: string;
}

// entryOf: blob entry at `commit` for `path`, or null when the path is absent
// (a deletion, e.g. the source of a rename).
export function entryOf(commit: string, path: string): TreeEntry | null {
  const line = git(['ls-tree', commit, '--', path]);
  const m = /^(\d+) blob ([0-9a-f]+)\t/.exec(line);
  return m ? { mode: m[1], sha: m[2] } : null;
}
