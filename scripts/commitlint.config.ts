// commitlint rules: conventional type + gitmoji header shape, body line length,
// and: a `!` breaking marker requires a BREAKING CHANGE: footer.
// Loaded by commitlint via jiti (TypeScript config supported).

type ParsedCommit = {
  breakmark?: string | null;
  footer?: string | null;
  notes?: Array<{ title?: string; text?: string }>;
};

const BREAKING_FOOTER = /^BREAKING[ -]CHANGE\b/;

function hasBreakingFooter(parsed: ParsedCommit): boolean {
  const notes = Array.isArray(parsed.notes) ? parsed.notes : [];
  if (notes.some((note) => BREAKING_FOOTER.test(String(note?.title ?? '')))) return true;
  return BREAKING_FOOTER.test(String(parsed.footer ?? ''));
}

export default {
  parserPreset: {
    parserOpts: {
      headerPattern: /^(\w+)(?:\(([a-z0-9-]+)\))?(!?): :([a-z0-9_+-]+): (.+)$/,
      headerCorrespondence: ['type', 'scope', 'breakmark', 'gitmoji', 'subject'],
    },
    defaultRules: [],
  },
  rules: {
    'type-enum': [
      2,
      'always',
      ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert'],
    ],
    'body-max-line-length': [2, 'always', 72],
    'breaking-requires-footer': [2, 'always'],
  },
  plugins: [
    {
      rules: {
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