// commitlint rules: conventional type, gitmoji header shape, body line length,
// and: a `!` breaking marker requires a BREAKING CHANGE: footer.
// scripts/gitmoji-insert.ts inserts the code by rules; the `gitmoji-shape` rule
// here is what the repair loop sees when a header is missing or malformed.
// Note: commitlint v21 ignores object-form parserPreset.headerPattern, so the
// shape is enforced as an explicit rule, not via the parser.
// `extends` is what installs the parser preset: without it commitlint parses
// nothing (type/scope/subject/notes all null), so every rule silently passes.
// Loaded by commitlint via jiti (TypeScript config supported).

const HEADER = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?): :([a-z0-9_+-]+): (.+)$/;

// The `!` breaking marker sits right before the colon: `type(scope)!: subject`.
// commitlint v21 does not expose a `breakmark` field, so read it off the header.
const BREAKING_MARK = /^[A-Za-z]+(?:\([^()]*\))?!:/;

type ParsedCommit = {
  header?: string | null;
  raw?: string | null;
};

// COMMIT_LINT_NO_GITMOJI=1 disables only the header gitmoji check; used before
// gitmoji-insert.ts runs, so the repair loop does not chase an absent emoji.
const NO_GITMOJI = typeof process !== 'undefined'
  && process.env?.COMMIT_LINT_NO_GITMOJI === '1';

// Scanned over the raw message, not `parsed.notes`: the conventional preset
// synthesizes a BREAKING CHANGE note from the header `!` alone, so a note can
// never tell us a footer was actually written.
const BREAKING_FOOTER = /^BREAKING[ -]CHANGE\b/m;

function hasBreakingMarker(parsed: ParsedCommit): boolean {
  return BREAKING_MARK.test(String(parsed.header ?? '').trim());
}

function hasBreakingFooter(parsed: ParsedCommit): boolean {
  return BREAKING_FOOTER.test(String(parsed.raw ?? ''));
}

export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'type-enum': [
      2,
      'always',
      ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'],
    ],
    'body-max-line-length': [2, 'always', 72],
    'breaking-requires-footer': [2, 'always'],
    'gitmoji-shape': [2, 'always'],
  },
  plugins: [
    {
      rules: {
        'gitmoji-shape': (parsed: ParsedCommit): [boolean, string] => {
          if (NO_GITMOJI) return [true, ''];
          const header = String(parsed.header ?? '').trim();
          if (HEADER.test(header)) return [true, ''];
          return [
            false,
            `header must read "type(scope)?: :gitmoji: subject" — exactly one :code: `
              + `between the colon and the subject, e.g. "feat(auth): :sparkles: add login"; `
              + `got: ${JSON.stringify(header)}`,
          ];
        },
        'breaking-requires-footer': (parsed: ParsedCommit): [boolean, string] => {
          if (!hasBreakingMarker(parsed)) return [true, ''];
          if (hasBreakingFooter(parsed)) return [true, ''];
          return [
            false,
            'header has ! (breaking change) but no BREAKING CHANGE: footer; '
              + 'add a footer block after a blank line: "BREAKING CHANGE: <what breaks and how>"',
          ];
        },
      },
    },
  ],
};