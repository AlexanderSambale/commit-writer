// commitlint gateway. One call per candidate message; no state.
// `gitmoji: false` sets COMMIT_LINT_NO_GITMOJI=1, which makes
// src/commitlint.config.ts skip only the `gitmoji-shape` rule.
// The gateway also owns the one repair the writer hands over: a colonless
// conventional header (`feat add x`) is normalised before linting, so
// commitlint sees a real header instead of `subject-empty` + `type-empty`.
// Pure message-shape logic — no git, no generation.

import { run } from './git.ts';
import { assetPath } from './paths.ts';

export type LintResult = { ok: true } | { ok: false; errors: string };

export interface LintOpts {
  gitmoji: boolean;
  config?: string;
}

// configPath: the packaged commitlint config (not cwd-relative, so it works
// from any repo). An explicit `opts.config` still wins.
const CONFIG_ASSET = 'src/commitlint.config.ts';
const configPath = (override?: string): string => override ?? assetPath(CONFIG_ASSET);
const CLI = ['-y', '@commitlint/cli@21'];

// Conventional types commitlint's type-enum accepts (plus the `revert`
// special). Kept in sync with src/commitlint.config.ts.
const KNOWN_TYPES = new Set([
  'feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert',
]);

// Header: type, optional scope, optional !, then the subject.
const HEADER = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?):\s*(.*)$/;

// A gitmoji an earlier attempt may already have placed at the front of the
// subject, before the letter that subject-capital cares about.
const LEADING_CODE = /^(:[a-z0-9_+-]+:\s*)/;
// Same header with the colon missing: group 3 is the whitespace that stood in
// for `:` (e.g. `feat(auth) add login`, `feat add login`, `feat(auth)! add login`).
const HEADER_NO_COLON = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?)\s+(.*)$/;

// capitalizeSubject: upper-case the first letter of the subject so commitlint
// `subject-capital` passes without a repair round. A leading `:code:` is
// skipped; a non-letter first char is left alone.
function capitalizeSubject(subject: string): string {
  const code = LEADING_CODE.exec(subject)?.[1] ?? '';
  const rest = subject.slice(code.length);
  return code + rest.replace(/^([a-z])/, (_m, c: string) => c.toUpperCase());
}

// repairHeader: normalise the header before commitlint parses it — give a
// colonless conventional header its `:` back, and capitalise the subject's
// first word. Only a known type is repaired — a prose line that happens to
// start with a word and a space is left for commitlint to reject. Body is
// never touched.
export function repairHeader(message: string): string {
  const cut = message.indexOf('\n');
  const header = (cut < 0 ? message : message.slice(0, cut)).trimEnd();
  const body = cut < 0 ? '' : message.slice(cut);
  const match = HEADER.exec(header) ?? HEADER_NO_COLON.exec(header);
  if (!match) return message;
  if (!HEADER.test(header) && !KNOWN_TYPES.has(match[1])) return message;
  const [, type, scope, breakmark, subject] = match;
  const prefix = `${type}${scope ? `(${scope})` : ''}${breakmark}: `;
  const fixed = capitalizeSubject(subject);
  if (fixed === subject && HEADER.test(header)) return message;
  return `${prefix}${fixed}${body}`;
}

// lintMessage: the writer's handoff to the linter. `emit` receives the message
// as it was actually handed over (repaired, and the text commitlint echoes);
// the returned violations are always about that same text.
export function lintMessage(
  msg: string,
  opts: LintOpts,
  emit?: (candidate: string) => void,
): LintResult {
  const candidate = repairHeader(msg);
  emit?.(candidate);
  return lintCheck(candidate, opts);
}

// Commitlint boilerplate that carries no diagnosis: the `found N problems`
// summary and the help line. Stripped so the repair context (and -v output)
// shows only the actual rule violations.
const NOISE = [
  /^✖\s+found \d+ problems?, \d+ warnings?$/,
  /^ⓘ\s+Get help:/,
];

// INPUT_MARKER: opens commitlint's echo of the message it linted. The message
// itself is not a diagnosis, so the block is dropped up to the first violation.
const INPUT_MARKER = /^\s*⧗\s*--- input ---$/;
const VIOLATION = /^✖\s/;

// filterLintErrors: drop the input echo block and boilerplate lines, keep rule
// violations verbatim. Everything before the first `✖ ` line is echo/summary.
export function filterLintErrors(raw: string): string {
  const lines = raw.split('\n');
  const firstViolation = lines.findIndex((l) => VIOLATION.test(l));
  const body = firstViolation < 0 ? lines : lines.slice(firstViolation);
  const kept = body.filter((line) => {
    const t = line.trimEnd();
    return !INPUT_MARKER.test(t) && !NOISE.some((re) => re.test(t));
  });
  return kept.join('\n').trim();
}

export function lintCheck(msg: string, opts: LintOpts): LintResult {
  const env = { ...process.env };
  if (!opts.gitmoji) env.COMMIT_LINT_NO_GITMOJI = '1';
  const cl = run(
    'npx',
    [...CLI, '--config', configPath(opts.config)],
    { input: `${msg}\n`, env },
  );
  if (cl.status !== 0) return { ok: false, errors: filterLintErrors(cl.stdout + cl.stderr) };
  return { ok: true };
}

// lintToolAvailable: preflight that @commitlint/cli can be fetched.
export function lintToolAvailable(): boolean {
  return run('npx', [...CLI, '--version']).status === 0;
}
