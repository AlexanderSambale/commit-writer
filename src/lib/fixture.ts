// Test fixture: a throwaway git repo with linear history, plus a fake-pi /
// fake-npx shim directory that can be put on PATH.

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { run } from './git.ts';

export interface FixtureRepo {
  dir: string;
  shims: string;
  git(args: string[]): string;
  writeShim(name: string, body: string): void;
  installScriptFiles(): void;
  cleanup(): void;
}

// SCRIPT_FILES: repo-relative files the scripts preflight (system prompts,
// commitlint config), copied into the fixture uncommitted.
const SCRIPT_FILES = [
  'system-prompts/commit-split.md',
  'system-prompts/commit-squash.md',
  'system-prompts/commit-rewrite.md',
  'src/commitlint.config.ts',
];

// installScriptFiles: copy SCRIPT_FILES into the fixture and write a
// .gitignore that ignores exactly those paths, so `git add -A` never commits
// an asset (e.g. src/commitlint.config.ts) into a commit's changed-files list.
function installScriptFiles(dir: string): void {
  const repoRoot = resolve(import.meta.dirname, '..', '..');
  for (const rel of SCRIPT_FILES) {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    writeFileSync(join(dir, rel), readFileSync(join(repoRoot, rel)));
  }
  writeFileSync(join(dir, '.gitignore'), `${SCRIPT_FILES.map((f) => `${f}\n`).join('')}`);
}

const INIT_ENV = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 't@example.com',
};

// makeRepo: empty repo, one initial commit named `init`.
export function makeRepo(): FixtureRepo {
  const dir = mkdtempSync(join(tmpdir(), 'commit-script-fixture-'));
  const shims = join(dir, '.shims');
  mkdirSync(shims, { recursive: true });
  const git = (args: string[]): string => {
    const r = run('git', ['-C', dir, ...args], { env: { ...process.env, ...INIT_ENV } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
    return r.stdout.trim();
  };
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.name', 'Test']);
  git(['config', 'user.email', 't@example.com']);
  return {
    dir, shims, git,
    writeShim(name: string, body: string) {
      const p = join(shims, name);
      writeFileSync(p, body, { mode: 0o755 });
      chmodSync(p, 0o755);
    },
    installScriptFiles() {
      installScriptFiles(dir);
    },
    cleanup() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function write(root: string, path: string, content: string): void {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), content);
}

export function commitAll(repo: FixtureRepo, message: string): string {
  repo.git(['add', '-A']);
  repo.git(['commit', '-q', '-m', message]);
  return repo.git(['rev-parse', 'HEAD']);
}
