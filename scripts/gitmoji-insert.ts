#!/usr/bin/env node
// Last step of the commit-writer pipeline: insert exactly one gitmoji into a
// conventional-commit header. Pure rules — no model, no network, idempotent.
//
// Precedence:
//   1. revert              -> :rewind: (hard override)
//   2. breaking header (!) -> :boom:   (hard override)
//   3. gitmoji already in the subject (the model or an earlier run chose one)
//      -> kept when its total score >= GITMOJI_THRESHOLD, else re-scored
//   4. weighted score: path clues + commit-message regex clues
//      -> highest total wins when it reaches GITMOJI_THRESHOLD
//   5. type default (the weak fallback)
//
// Path clues are contributions, not gates: a mixed diff (scripts + tests)
// accumulates both scores and the stronger signal wins. The subject is
// re-emitted with any existing :code: stripped, so the header always carries
// exactly one gitmoji and never duplicates one.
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

// Minimum total score for a scored (non-default) pick; below it the type
// default wins. Tuned so a single weak clue (a lone `scripts/` path, a lone
// "config" word) cannot beat the default on its own.
export const GITMOJI_THRESHOLD = 5;

// Within THRESHOLD_MARGIN of the top score, ties are broken by wildcard rank
// (lower wins), then RULE order.
const THRESHOLD_MARGIN = 2;
const WILDCARD_RANK = 20;

type Clue = { code: string; weight: number; path?: RegExp; text?: RegExp };
type Rule = { code: string; path?: RegExp; text?: RegExp; wildcard?: boolean };

// Once-per-commit path clue weights (a file matching two patterns counts both).
const PATH_CLUES: Clue[] = [
  { code: 'see_no_evil', weight: 8, path: /(^|\/)\.gitignore$/ },
  { code: 'page_facing_up', weight: 8, path: /(^|\/)(LICENSE|LICENCE|COPYING|NOTICE)(\.\w+)?$/ },
  { code: 'closed_lock_with_key', weight: 9, path: /\.sops\.ya?ml$|\.pem$|\.key$|(^|\/)secrets?\/|(^|\/)\.env/ },
  { code: 'card_file_box', weight: 9, path: /(^|\/)migrations?\// },
  { code: 'camera_flash', weight: 8, path: /\.snap$|(^|\/)__snapshots__\// },
  { code: 'pushpin', weight: 8, path: /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum|flake\.lock)$/ },
  { code: 'bricks', weight: 8, path: /(^|\/)(Dockerfile[\w.-]*|compose\.ya?ml|docker-compose\.ya?ml|flake\.nix)$|\.tf$|(^|\/)(k8s|kubernetes|helm|terraform)\// },
  { code: 'globe_with_meridians', weight: 8, path: /(^|\/)(i18n|l10n|locales)\/|\.pott?$/ },
  { code: 'label', weight: 6, path: /\.d\.ts$|(^|\/)types\// },
  { code: 'white_check_mark', weight: 7, path: /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.py$|(^|\/)test_[\w]+\.py$/ },
  { code: 'memo', weight: 6, path: /\.mdx?$/i },
  { code: 'memo', weight: 7, path: /(^|\/)docs?\/|(^|\/)README/ },
  // hammer: scripts/bin is a weak clue — a mixed diff that merely touches a
  // script (plus docs/tests) must not be labeled as a script change.
  { code: 'hammer', weight: 4, path: /(^|\/)(scripts|bin)\// },
  // wrench: config files are weaker still — `docs/commit-scripts.md` matched
  // `[^/]*config` before, and nearly every diff touches a *.json somewhere.
  { code: 'wrench', weight: 3, path: /\.(json|ya?ml|toml|ini|cfg|conf|properties)$|(^|\/)[^/]*config[^/]*\.[a-z]+$/ },
  { code: 'hammer', weight: 6, text: /(^|\/)(package\.json|Makefile|justfile)$/i },
];

// Message clues: hit when the commit subject is about the *work* the code
// does, not which directory the diff touched. Scored on subject + body.
const TEXT_CLUES: Clue[] = [
  { code: 'construction_worker', weight: 6, text: /\b(ci|pipeline)\b|github[ -]actions?|workflow/ },
  { code: 'green_heart', weight: 6, text: /\bfix(es|ed|ing)?\b[^\n]*\b(ci|build|pipeline|tests?)\b/ },
  { code: 'globe_with_meridians', weight: 6, text: /\b(i18n|l10n|locale|translations?|translates?|localiz(e|ed|ing|ation))\b/i },
  { code: 'label', weight: 5, text: /\b(types?|typings?|type\s+definitions?)\b/ },
  { code: 'bricks', weight: 6, text: /\b(docker(ize|file|image)?|container|compose|deploy|deployment|infra(structure)?|kubernetes|k8s|helm|terraform)\b/i },
  { code: 'white_check_mark', weight: 6, text: /\b(test|tests|testing|unit\s+test|spec|specs|coverage|assert(ion)?s?)\b/i },
  { code: 'pushpin', weight: 5, text: /\b(bump|pin|lock|lockfile|upgrade|dependenc(y|ies)|version\s+bump)\b|\b(deps|dependencies)\b/i },
  { code: 'card_file_box', weight: 6, text: /\b(migrat(e|ed|ing|ion|ions)|schema\s+migration)\b/i },
  { code: 'memo', weight: 5, text: /\b(docs?|documentation|readme|document(ed|ing)?)\b/i },
  { code: 'cleaning', weight: 5, text: /\b(clean(up)?|tidy|lint|format(ting)?|whitespace|rename|remove\s+dead|dead\s+code)\b/i },
  { code: 'zap', weight: 6, text: /\b(perf(ormance)?|speed\s+up|optimi[sz]e|latency|faster|cache|caching)\b/i },
  { code: 'bug', weight: 6, text: /\b(fix(es|ed|ing)?|bug|hotfix|crash|error|broken|regression)\b/i },
  { code: 'art', weight: 5, text: /\b(style|formatting|whitespace|indent(ation)?)\b/i },
  { code: 'recycle', weight: 5, text: /\b(refactor|restructure|simplif(y|ies|ied)|extract|inline|reorganize)\b/i },
  { code: 'sparkles', weight: 4, text: /\b(add|adds|added|introduce|implement|feature|support)\b/i },
  { code: 'hammer', weight: 4, text: /\b(script|scripts|tooling|tool|cli|bin|bootstrap)\b/i },
];

// Scored rules in RULE order (tie-break). `wildcard` rules are the generic
// catch-alls — they win only with a clear margin. hammer/scripts is a weak
// contributor, not a gate: a diff that also changes tests depends on the
// weights, not on table position.
const RULES: Rule[] = [
  { code: 'see_no_evil', path: /(^|\/)\.gitignore$/ },
  { code: 'page_facing_up', path: /(^|\/)(LICENSE|LICENCE|COPYING|NOTICE)(\.\w+)?$/ },
  { code: 'closed_lock_with_key', path: /\.sops\.ya?ml$|\.pem$|\.key$|(^|\/)secrets?\/|(^|\/)\.env/ },
  { code: 'card_file_box', path: /(^|\/)migrations?\//, text: /\b(migrat(e|ed|ing|ion|ions)|schema\s+migration)\b/i },
  { code: 'camera_flash', path: /\.snap$|(^|\/)__snapshots__\// },
  { code: 'construction_worker', path: /(^|\/)\.github\/workflows\//, text: /\b(ci|pipeline)\b|github[ -]actions?|workflow/ },
  { code: 'green_heart', path: /(^|\/)\.github\/workflows\/|(^|\/)\.circleci\/|(^|\/)\.gitlab-ci\.ya?ml$/ },
  { code: 'pushpin', path: /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum|flake\.lock)$/, text: /\b(bump|pin|lock|lockfile|upgrade|dependenc(y|ies)|version\s+bump)\b|\b(deps|dependencies)\b/i },
  { code: 'bricks', path: /(^|\/)(Dockerfile[\w.-]*|compose\.ya?ml|docker-compose\.ya?ml|flake\.nix)$|\.tf$|(^|\/)(k8s|kubernetes|helm|terraform)\//, text: /\b(docker(ize|file|image)?|container|compose|deploy|deployment|infra(structure)?|kubernetes|k8s|helm|terraform)\b/i },
  { code: 'globe_with_meridians', path: /(^|\/)(i18n|l10n|locales)\/|\.pott?$/, text: /\b(i18n|l10n|locale|translations?|translates?|localiz(e|ed|ing|ation))\b/i },
  { code: 'label', path: /\.d\.ts$|(^|\/)types\//, text: /\b(types?|typings?|type\s+definitions?)\b/ },
  { code: 'white_check_mark', path: /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.py$|(^|\/)test_[\w]+\.py$/, text: /\b(test|tests|testing|unit\s+test|spec|specs|coverage|assert(ion)?s?)\b/i },
  { code: 'memo', path: /\.mdx?$|(^|\/)docs?\/|(^|\/)README/i, text: /\b(docs?|documentation|readme|document(ed|ing)?)\b/i },
  { code: 'hammer', path: /(^|\/)(scripts|bin)\//, text: /\b(script|scripts|tooling|tool|cli|bin|bootstrap)\b/i },
  { code: 'wrench', path: /\.(json|ya?ml|toml|ini|cfg|conf|properties)$|(^|\/)[^/]*config[^/]*\.[a-z]+$/, wildcard: true },
];

const scoreOf = (rules: Rule[], subject: string, files: string[]): Map<string, number> => {
  const scores = new Map<string, number>();
  const add = (code: string, w: number): void => {
    scores.set(code, (scores.get(code) ?? 0) + w);
  };
  for (const clue of PATH_CLUES) {
    if (clue.path && files.some((f) => clue.path!.test(f))) add(clue.code, clue.weight);
  }
  for (const clue of TEXT_CLUES) {
    if (clue.text && clue.text.test(subject)) add(clue.code, clue.weight);
  }
  for (const rule of rules) {
    if (rule.path && files.some((f) => rule.path!.test(f))) add(rule.code, 1);
    if (rule.text && rule.text.test(subject)) add(rule.code, 1);
  }
  return scores;
};

// bestRule: highest score >= threshold; within THRESHOLD_MARGIN of the top,
// wildcards yield, then RULE order decides. undefined = no scored winner.
const bestRule = (scores: Map<string, number>): string | undefined => {
  const entries = [...scores.entries()].filter(([, s]) => s >= GITMOJI_THRESHOLD);
  if (entries.length === 0) return undefined;
  const top = Math.max(...entries.map(([, s]) => s));
  const near = entries.filter(([, s]) => top - s <= THRESHOLD_MARGIN);
  const rank = (code: string): number => {
    const r = RULES.find((x) => x.code === code);
    return r?.wildcard ? WILDCARD_RANK : RULES.indexOf(r!);
  };
  near.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
  return near[0][0];
};

// pickGitmoji: resolve the single gitmoji code for one commit (no colons).
// `existing` is a :code: the message already carried, if any.
export function pickGitmoji(
  type: string,
  breaking: boolean,
  files: string[],
  message = '',
  existing?: string,
): string {
  if (type === 'revert') return 'rewind';
  if (breaking) return 'boom';
  const scores = scoreOf(RULES, message, files);
  if (existing) {
    const total = scores.get(existing) ?? 0;
    if (!RULES.some((r) => r.code === existing) || total >= GITMOJI_THRESHOLD) return existing;
  }
  const winner = bestRule(scores);
  if (winner) return winner;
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
  const existing = EXISTING_CODE.exec(subject)?.[1];
  const stripped = subject.replace(EXISTING_CODE, '').trim();
  const code = pickGitmoji(type, breakmark === '!', files, `${stripped}${body}`, existing);
  const prefix = `${type}${scope ? `(${scope})` : ''}${breakmark}: :${code}: `;
  return `${prefix}${stripped}${body}`;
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
