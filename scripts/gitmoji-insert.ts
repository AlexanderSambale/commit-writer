#!/usr/bin/env node
// Last step of the commit-writer pipeline: insert exactly one gitmoji into a
// conventional-commit header. Pure rules — no model, no network, idempotent.
//
// Precedence:
//   1. revert              -> :rewind: (hard override)
//   2. breaking header (!) -> :boom:   (hard override)
//   3. gitmoji already in the subject (model or earlier run):
//      kept when its score clears GITMOJI_THRESHOLD; else re-scored
//   4. weighted score: path clues + commit-message regex clues; highest total
//      wins when it clears GITMOJI_THRESHOLD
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
// Header with the colon missing, e.g. `feat(auth) add login`, `feat add login`,
// `feat(auth)! add login`. Group 3 is the whitespace that stood in for `:`.
const HEADER_NO_COLON = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?)\s+(.*)$/;
// A gitmoji an earlier attempt may already have placed at the front of the subject.
const EXISTING_CODE = /^:([a-z0-9_+-]+):\s*/;

// addMissingColon: gitmoji-insert owns the header shape, so a model that omits
// the `type(scope): ` colon is repaired here instead of surfacing as
// commitlint's `subject-empty` + `type-empty` (the colon-less header parses as
// a single empty type and empty subject). Only a known conventional type (or
// the `revert` special) is repaired: a prose line that happens to start with a
// word and a space must be left alone for commitlint to reject. Body is never
// touched.
export function addMissingColon(message: string): string {
  const cut = message.indexOf('\n');
  const header = (cut < 0 ? message : message.slice(0, cut)).trimEnd();
  const body = cut < 0 ? '' : message.slice(cut);
  if (HEADER.test(header)) return message;
  const match = HEADER_NO_COLON.exec(header);
  if (!match || !isKnownType(match[1])) return message;
  const [, type, scope, breakmark, subject] = match;
  return `${type}${scope ? `(${scope})` : ''}${breakmark}: ${subject}${body}`;
}

// isKnownType: a type commitlint's type-enum accepts (plus `revert`, which
// pickGitmoji special-cases).
const isKnownType = (type: string): boolean => type in TYPE_DEFAULTS;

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

// Minimum total score for a scored pick; below it the type default wins.
// Tuned so one weak clue alone (a bare `scripts/` path, a `*.json` file, an
// "add ..." subject) cannot beat the default.
export const GITMOJI_THRESHOLD = 5;

// Within THRESHOLD_MARGIN of the top score, RULE order breaks the tie; generic
// catch-alls and codes with no rule entry rank last.
const THRESHOLD_MARGIN = 2;
const WILDCARD_RANK = 20;

// The header type is evidence too: bump its own gitmoji so a `docs:` header
// with a test-touching diff still resolves to :memo:.
const TYPE_BONUS = 3;

type Rule = {
  code: string;
  // Weight of a path hit, and of a message hit; 0 = clue not scored.
  path: number;
  text: number;
  pathRe?: RegExp;
  textRe?: RegExp;
  wildcard?: boolean;
};

// One scored table. Order = tie-break rank, strongest/most specific first;
// generic catch-alls last. `hammer` (scripts/bin) is a weak contributor, not a
// gate: a diff that also changes docs/tests accumulates their score too.
const RULES: Rule[] = [
  { code: 'see_no_evil', path: 8, text: 0, pathRe: /(^|\/)\.gitignore$/ },
  { code: 'page_facing_up', path: 8, text: 0, pathRe: /(^|\/)(LICENSE|LICENCE|COPYING|NOTICE)(\.\w+)?$/ },
  { code: 'closed_lock_with_key', path: 9, text: 0, pathRe: /\.sops\.ya?ml$|\.pem$|\.key$|(^|\/)secrets?\/|(^|\/)\.env/ },
  { code: 'card_file_box', path: 9, text: 6, pathRe: /(^|\/)migrations?\//, textRe: /\b(migrat(e|ed|ing|ion|ions)|schema\s+migration)\b/i },
  { code: 'camera_flash', path: 8, text: 0, pathRe: /\.snap$|(^|\/)__snapshots__\// },
  { code: 'construction_worker', path: 6, text: 6, pathRe: /(^|\/)\.github\/workflows\//, textRe: /\b(ci|pipeline)\b|github[ -]actions?|workflow/ },
  { code: 'green_heart', path: 6, text: 6, pathRe: /(^|\/)\.github\/workflows\/|(^|\/)\.circleci\/|(^|\/)\.gitlab-ci\.ya?ml$/, textRe: /\b(fix(es|ed|ing)?|green)\b[^\n]*\b(ci|build|pipeline)\b/ },
  { code: 'pushpin', path: 8, text: 5, pathRe: /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|go\.sum|flake\.lock)$/, textRe: /\b(bump|pin|lock|lockfile|upgrade|dependenc(y|ies)|version\s+bump|deps)\b/i },
  { code: 'bricks', path: 8, text: 6, pathRe: /(^|\/)(Dockerfile[\w.-]*|compose\.ya?ml|docker-compose\.ya?ml|flake\.nix)$|\.tf$|(^|\/)(k8s|kubernetes|helm|terraform)\//, textRe: /\b(docker(ize|file|image)?|container|compose|deploy|deployment|infra(structure)?|kubernetes|k8s|helm|terraform)\b/i },
  { code: 'globe_with_meridians', path: 8, text: 6, pathRe: /(^|\/)(i18n|l10n|locales)\/|\.pott?$/, textRe: /\b(i18n|l10n|locale|translations?|translates?|localiz(e|ed|ing|ation))\b/i },
  { code: 'label', path: 6, text: 5, pathRe: /\.d\.ts$|(^|\/)types\//, textRe: /\b(types?|typings?|type\s+definitions?)\b/ },
  { code: 'white_check_mark', path: 7, text: 6, pathRe: /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$|_test\.py$|(^|\/)test_[\w]+\.py$/, textRe: /\b(test|tests|testing|unit\s+test|spec|specs|coverage|assert(ion)?s?)\b/i },
  { code: 'memo', path: 6, text: 5, pathRe: /\.mdx?$|(^|\/)docs?\/|(^|\/)README/i, textRe: /\b(docs?|documentation|readme|document(ed|ing)?)\b/i },
  { code: 'hammer', path: 3, text: 4, pathRe: /(^|\/)(scripts|bin)\//i, textRe: /\b(script|scripts|tooling|tool|cli|bin|bootstrap)\b/i },
  { code: 'bug', path: 0, text: 6, textRe: /\b(fix(es|ed|ing)?|bug|hotfix|crash|error|broken|regression)\b/i },
  { code: 'zap', path: 0, text: 6, textRe: /\b(perf(ormance)?|optimize|optimise|latency|throughput|speed\s*up|faster)\b/i },
  { code: 'wrench', path: 2, text: 0, pathRe: /\.(json|ya?ml|toml|ini|cfg|conf|properties)$|(^|\/)[^/]*config[^/]*\.[a-z]+$/, wildcard: true },
];

// scoreOf: sum weights of every matching path and message clue.
const scoreOf = (subject: string, files: string[]): Map<string, number> => {
  const scores = new Map<string, number>();
  const add = (code: string, w: number): void => {
    if (w > 0) scores.set(code, (scores.get(code) ?? 0) + w);
  };
  for (const rule of RULES) {
    if (rule.pathRe && files.some((f) => rule.pathRe!.test(f))) add(rule.code, rule.path);
    if (rule.textRe && rule.textRe.test(subject)) add(rule.code, rule.text);
  }
  return scores;
};

// rankOf: rule table position; wildcards and codes without a rule entry last.
const rankOf = (code: string): number => {
  const i = RULES.findIndex((r) => r.code === code);
  if (i < 0) return WILDCARD_RANK + 1; // scored without a rule entry
  return RULES[i].wildcard ? WILDCARD_RANK : i;
};

export interface ScoredCode {
  code: string;
  score: number;
}

// SCOREBOARD_SIZE: candidates reported for -v. The scoreboard is a diagnostic:
// it always shows this many scored entries (or every entry when fewer exist),
// including entries under GITMOJI_THRESHOLD, so a near-miss is traceable.
const SCOREBOARD_SIZE = 3;

// compareForDisplay: highest score first, then rule order (wildcards/unknown
// last), then code name.
const compareForDisplay = (a: [string, number], b: [string, number]): number =>
  b[1] - a[1] || rankOf(a[0]) - rankOf(b[0]) || a[0].localeCompare(b[0]);

// ranked: every scored candidate, ordered for display. The first entry is the
// winner, matching pickGitmoji's decision: candidates within THRESHOLD_MARGIN of
// the top are near-ties, resolved by rule order, so the displayed list puts the
// winner first even when a near-tie scored higher. Threshold filtering is not
// applied here — callers decide; the winner is undefined only when nothing
// scored at all.
export function ranked(scores: Map<string, number>): ScoredCode[] {
  const entries = [...scores.entries()];
  if (entries.length === 0) return [];
  const top = Math.max(...entries.map(([, s]) => s));
  const near = entries.filter(([, s]) => top - s <= THRESHOLD_MARGIN);
  const far = entries.filter(([, s]) => top - s > THRESHOLD_MARGIN);
  near.sort((a, b) => rankOf(a[0]) - rankOf(b[0]) || a[0].localeCompare(b[0]));
  far.sort(compareForDisplay);
  const winner = near[0];
  const rest = [...near.slice(1), ...far].sort(compareForDisplay);
  return [winner, ...rest].map(([code, score]) => ({ code, score }));
}

// bestRule: the scored winner, or undefined when nothing clears the threshold.
// The winner is ranked()'s first entry, so its score decides — not the max.
const bestRule = (scores: Map<string, number>): string | undefined => {
  const first = ranked(scores)[0];
  return first && first.score >= GITMOJI_THRESHOLD ? first.code : undefined;
};

// pickGitmoji: resolve the single gitmoji code for one commit (no colons).
// `message` is the full commit text (subject + body); `existing` is a :code:
// the header already carried, if any.
export function pickGitmoji(
  type: string,
  breaking: boolean,
  files: string[],
  message = '',
  existing?: string,
): string {
  if (type === 'revert') return 'rewind';
  if (breaking) return 'boom';
  const scores = scoreOfWithType(type, message, files);
  const winner = bestRule(scores);
  if (existing) {
    const total = scores.get(existing) ?? 0;
    // Keep a model-chosen code only when it clears the threshold; an
    // unsupported `:zap:` on a plain feature falls back to the scored winner.
    if (total >= GITMOJI_THRESHOLD) return existing;
  }
  if (winner) return winner;
  // Unknown type: commitlint's type-enum rejects it; pick a neutral default.
  return TYPE_DEFAULTS[type] ?? 'sparkles';
}

// explainGitmoji: the decision plus the ranked scoreboard behind it, for -v.
export interface GitmojiChoice {
  code: string;
  // Why `code` won: a hard override, a kept existing code, the scoreboard,
  // or the type fallback.
  reason: 'override' | 'existing' | 'scored' | 'default';
  // Top SCOREBOARD_SIZE scored codes, winner first; threshold ignored.
  candidates: ScoredCode[];
}

export function explainGitmoji(
  type: string,
  breaking: boolean,
  files: string[],
  message = '',
  existing?: string,
): GitmojiChoice {
  const code = pickGitmoji(type, breaking, files, message, existing);
  const candidates = scoreboard(code, type, scoreOfWithType(type, message, files));
  return { code, reason: reasonOf(type, breaking, code, candidates, existing), candidates };
}

// scoreboard: exactly SCOREBOARD_SIZE candidates for -v, `winner` first with
// its real score (0 when nothing scored it), then the highest remaining scores,
// then unscored rule codes padding to size. The threshold is ignored: a
// near-miss is exactly what a reader wants to see.
function scoreboard(
  winner: string,
  type: string,
  scores: Map<string, number>,
): ScoredCode[] {
  const rest = ranked(scores).filter((c) => c.code !== winner);
  const first: ScoredCode = { code: winner, score: scores.get(winner) ?? 0 };
  const pad = unscoredCandidates(type, scores, winner)
    .slice(0, Math.max(0, SCOREBOARD_SIZE - 1 - rest.length));
  return [first, ...rest, ...pad.map((code) => ({ code, score: 0 }))]
    .slice(0, SCOREBOARD_SIZE);
}

// unscoredCandidates: rule codes (in rank order) that scored nothing, starting
// with the type default so a default pick is always named on the board.
function unscoredCandidates(type: string, scores: Map<string, number>, winner: string): string[] {
  const codes = RULES.map((r) => r.code).filter((c) => !scores.has(c) && c !== winner);
  const own = TYPE_DEFAULTS[type];
  return own && !scores.has(own) && own !== winner ? [own, ...codes] : codes;
}

// scoreOfWithType: scoreOf plus the declared-type bonus, so explain and
// pickGitmoji see identical evidence.
function scoreOfWithType(type: string, message: string, files: string[]): Map<string, number> {
  const scores = scoreOf(message, files);
  const own = TYPE_DEFAULTS[type];
  if (own && scores.has(own)) scores.set(own, (scores.get(own) ?? 0) + TYPE_BONUS);
  return scores;
}

function reasonOf(
  type: string,
  breaking: boolean,
  code: string,
  candidates: ScoredCode[],
  existing?: string,
): GitmojiChoice['reason'] {
  if (type === 'revert' || breaking) return 'override';
  if (existing && existing === code) return 'existing';
  const head = candidates[0];
  if (head && head.code === code && head.score >= GITMOJI_THRESHOLD) return 'scored';
  return 'default';
}

// insertGitmoji: rewrite one message's header, body untouched. An unparseable
// header is returned as-is so commitlint (not this step) reports the shape error.
// `onChoice` (optional) receives the scoring decision for -v diagnostics.
export function insertGitmoji(
  message: string,
  files: string[],
  onChoice?: (choice: GitmojiChoice) => void,
): string {
  const repaired = addMissingColon(message);
  const cut = repaired.indexOf('\n');
  const header = (cut < 0 ? repaired : repaired.slice(0, cut)).trimEnd();
  const body = cut < 0 ? '' : repaired.slice(cut);
  const match = HEADER.exec(header);
  if (!match) return message;
  const [, type, scope, breakmark, subject] = match;
  const existing = EXISTING_CODE.exec(subject)?.[1];
  const stripped = subject.replace(EXISTING_CODE, '').trim();
  const fullText = `${stripped}${body}`;
  const breaking = breakmark === '!';
  const code = pickGitmoji(type, breaking, files, fullText, existing);
  onChoice?.(explainGitmoji(type, breaking, files, fullText, existing));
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
