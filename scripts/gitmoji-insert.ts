#!/usr/bin/env node
// Last step of the commit-writer pipeline: insert exactly one gitmoji into a
// conventional-commit header. Pure rules — no model, no network, idempotent.
//
// Precedence, first match wins:
//   1. revert              -> :rewind:
//   2. breaking header (!) -> :boom:
//   3. changed-path rules  (strongest evidence of what the diff touched)
//   4. type defaults
//
// The subject is re-emitted with any existing :code: stripped, so the header
// always carries exactly one gitmoji and never duplicates one.
//
// Usage:
//   node scripts/gitmoji-insert.ts <COMMIT_SHA> < message.txt   # files from git
//   node scripts/gitmoji-insert.ts --files a.ts,docs/x.md --header "feat: x"
// Exit 0 = message with gitmoji on stdout. Exit 1 = usage/git error.

declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  stdout: { write(s: string): void };
  stderr: { write(s: string): void };
  exit(code?: number): never;
};
declare module 'node:fs' {
  export function readFileSync(fd: number, encoding: 'utf8'): string;
}
declare module 'node:child_process' {
  export function spawnSync(
    command: string,
    args: readonly string[],
    options?: { encoding?: 'utf8' },
  ): { status: number | null; stdout: string; stderr: string };
}

import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

// Header: type, optional scope, optional !, then the subject.
const HEADER = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?):\s*(.*)$/;
// A gitmoji an earlier attempt may already have placed at the front of the subject.
const EXISTING_CODE = /^:([a-z0-9_+-]+):\s*/;

const TYPE_DEFAULTS: Record<string, string> = {
  feat: 'sparkles',
  fix: 'bug',
  docs: 'memo',
  style: 'art',
  refactor: 'recycle',
  perf: 'zap',
  test: 'white_check_mark',
  build: 'package',
  ci: 'green_heart',
  chore: 'wrench',
  revert: 'rewind',
};

type Rule = { code: string; test(files: string[], type: string): boolean };
// hit: true when any changed path matches the pattern.
const hit = (files: string[], re: RegExp): boolean => files.some((f) => re.test(f));

// Ordered strongest-signal first; generic catch-alls last.
const PATH_RULES: Rule[] = [
  { code: 'see_no_evil', test: (files) => hit(files, /(^|\/)\.gitignore$/) },
  { code: 'page_facing_up', test: (files) => hit(files, /(^|\/)(LICENSE|LICENCE|COPYING|NOTICE)(\.\w+)?$/) },
  { code: 'closed_lock_with_key', test: (files) => hit(files, /\.sops\.ya?ml$|\.pem$|\.key$|(^|\/)secrets?\/|(^|\/)\.env/) },
  { code: 'card_file_box', test: (files) => hit(files, /(^|\/)migrations?\//) },
  { code: 'camera_flash', test: (files) => hit(files, /\.snap$|(^|\/)__snapshots__\//) },
  { code: 'construction_worker', test: (files, type) => type === 'ci' && hit(files, /(^|\/)\.github\/workflows\//) },
  { code: 'green_heart', test: (files, type) => type === 'fix' && hit(files, /(^|\/)\.github\/workflows\//) },
  { code: 'green_heart', test: (files) => hit(files, /(^|\/)\.github\/workflows\/|(^|\/)\.circleci\/|(^|\/)\.gitlab-ci\.ya?ml$/) },
  { code: 'pushpin', test: (files) => hit(files, /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum|flake\.lock)$/) },
  { code: 'bricks', test: (files) => hit(files, /(^|\/)(Dockerfile[\w.-]*|compose\.ya?ml|docker-compose\.ya?ml|flake\.nix)$|\.tf$|(^|\/)(k8s|kubernetes|helm|terraform)\//) },
  { code: 'globe_with_meridians', test: (files) => hit(files, /(^|\/)(i18n|l10n|locales)\/|\.pott?$/) },
  { code: 'label', test: (files) => hit(files, /\.d\.ts$|(^|\/)types\//) },
  { code: 'white_check_mark', test: (files) => hit(files, /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.py$|(^|\/)test_[\w]+\.py$/) },
  { code: 'memo', test: (files) => hit(files, /\.mdx?$/i) || hit(files, /(^|\/)docs?\/|(^|\/)README/) },
  { code: 'hammer', test: (files) => hit(files, /(^|\/)(scripts|bin)\//) },
  { code: 'wrench', test: (files) => hit(files, /\.(json|ya?ml|toml|ini|cfg|conf|properties)$|(^|\/)[^/]*config[^/]*\.[a-z]+$/) },
];

// pickGitmoji: resolve the single gitmoji code for one commit (no colons).
export function pickGitmoji(type: string, breaking: boolean, files: string[]): string {
  if (type === 'revert') return 'rewind';
  if (breaking) return 'boom';
  for (const rule of PATH_RULES) {
    if (rule.test(files, type)) return rule.code;
  }
  // Unknown type: commitlint's type-enum rejects it; pick a neutral default.
  return TYPE_DEFAULTS[type] ?? 'sparkles';
}

// insertGitmoji: rewrite one message's header, body untouched. An unparseable
// header is returned as-is so commitlint (not this step) reports the shape error.
export function insertGitmoji(message: string, files: string[]): string {
  const cut = message.indexOf('\n');
  const header = (cut < 0 ? message : message.slice(0, cut)).trimEnd();
  const body = cut < 0 ? '' : message.slice(cut);
  const match = HEADER.exec(header);
  if (!match) return message;
  const [, type, scope, breakmark, subject] = match;
  const prefix = `${type}${scope ? `(${scope})` : ''}${breakmark}: :${pickGitmoji(type, breakmark === '!', files)}: `;
  return `${prefix}${subject.replace(EXISTING_CODE, '').trim()}${body}`;
}

// changedFiles: paths touched by one commit (works for the root commit too).
export function changedFiles(sha: string): string[] {
  const r = spawnSync('git', ['show', '--name-only', '--format=', '--no-renames', sha], {
    encoding: 'utf8',
  });
  if (r.status !== 0) die(`git show ${sha} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
}

function die(msg: string, code = 1): never {
  process.stderr.write(`gitmoji-insert: ${msg}\n`);
  process.exit(code);
}

function main(): void {
  let files: string[] = [];
  let header = '';
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--files') files = (argv[++i] ?? '').split(',').filter(Boolean);
    else if (a === '--header') header = argv[++i] ?? '';
    else if (a === '-h' || a === '--help') die(USAGE, 2);
    else if (a.startsWith('--')) die(USAGE, 2);
    else files = changedFiles(a);
  }
  const message = header || readFileSync(0, 'utf8');
  process.stdout.write(`${insertGitmoji(message.trimEnd(), files)}\n`);
}

const USAGE = 'usage: gitmoji-insert.ts <COMMIT_SHA> < message.txt | --files a,b --header "type: subject"';

if (process.argv[1]?.endsWith('gitmoji-insert.ts')) main();