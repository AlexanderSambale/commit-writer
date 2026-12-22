// commitlint rules: conventional type, gitmoji header shape, body line length,
// and: a `!` breaking marker requires a BREAKING CHANGE: footer.
// scripts/gitmoji-insert.ts inserts the code by rules; the `gitmoji-shape` rule
// here is what the repair loop sees when a header is missing or malformed.
// Note: commitlint v21 ignores object-form parserPreset.headerPattern, so the
// shape is enforced as an explicit rule, not via the parser.
// Loaded by commitlint via jiti (TypeScript config supported).

const HEADER = /^(\w+)(?:\(([a-z0-9-]+)\))?(!?): :([a-z0-9_+-]+): (.+)$/;

type ParsedCommit = {
  header?: string | null;
  breakmark?: string | null;
  footer?: string | null;
  notes?: Array<{ title?: string; text?: string }>;
};

// COMMIT_LINT_NO_GITMOJI=1 disables only the header gitmoji check; used before
// gitmoji-insert.ts runs, so the repair loop does not chase an absent emoji.
const NO_GITMOJI = typeof process !== 'undefined'
  && process.env?.COMMIT_LINT_NO_GITMOJI === '1';

const BREAKING_FOOTER = /^BREAKING[ -]CHANGE\b/;

function hasBreakingFooter(parsed: ParsedCommit): boolean {
  const notes = Array.isArray(parsed.notes) ? parsed.notes : [];
  if (notes.some((note) => BREAKING_FOOTER.test(String(note?.title ?? '')))) return true;
  return BREAKING_FOOTER.test(String(parsed.footer ?? ''));
}

export default {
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
          if (parsed.breakmark !== '!') return [true, ''];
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