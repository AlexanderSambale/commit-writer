// commitlint rules: conventional type + gitmoji header shape, body line length.
// Loaded by commitlint via jiti (TypeScript config supported).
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
  },
};