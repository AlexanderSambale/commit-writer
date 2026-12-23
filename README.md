# commit-scripts

Rewrite git history with a noninteractive `pi` agent. Distributed as an npm
package: install it and run the commands as binaries. Every history command
builds new commits with `git commit-tree` on a fresh branch — the original
branch is left untouched, HEAD is checked out to the result.

## Install

```bash
npm install -g commit-scripts   # or: npm install --save-dev commit-scripts
```

This installs six binaries: `commit-splitter`, `commit-squash`,
`commit-writer`, `commit-rebase`, `branch-cleanup`, `gitmoji-insert`.

| Command | What it does |
|---|---|
| `commit-splitter` | Split commits into atomic, file-level commits (no lint) |
| `commit-squash` | Squash/reorder commits via one ordered plan per range (no lint) |
| `commit-writer` | Rewrite messages to conventional-commit + gitmoji |
| `commit-rebase` | Wrapper: splitter, squash, then writer |
| `branch-cleanup` | Delete leftover `split/`, `squash/`, `rewrite/`, `rebase/` branches |
| `gitmoji-insert` | Insert one gitmoji into a conventional header (pure rules) |

Full behavior and message rules: [docs/commit-scripts.md](docs/commit-scripts.md).

## Prerequisites

- Node ≥ 22.6 on `PATH`.
- `pi` on `PATH`.
- `git` on `PATH`, run inside a git repo.
- `npx` able to fetch `@commitlint/cli@21` (writer and wrapper only).

## CLI

```text
--model <pattern> [--thinking <level>] [-v] <START> [END]
```

- `START` inclusive; two args → `START^..END`.
- Single hash → `SHA^..HEAD` (from `SHA` through `HEAD`).
- Merge commit in range → exit 1.
- Exit codes: `0` ok, `1` runtime/preflight error, `2` usage/`--help`.

### Rewrite messages

```bash
commit-writer --model swift-qwen4 HEAD~5 HEAD
commit-writer --model swift-qwen4 abc1234
commit-writer --model swift-qwen4 --thinking high v1.2.0 HEAD
```

Result branch: `rewrite/<start7>-<end7>`.

### Split into atomic commits

```bash
commit-splitter --model swift-qwen4 HEAD~5 HEAD
commit-splitter --model swift-qwen4 -v abc1234
```

Result branch: `split/<start7>-<end7>`. Split groups get the literal message
`wip`; kept commits keep their original message.

### Squash and reorder commits

```bash
commit-squash --model swift-qwen4 HEAD~5 HEAD
commit-squash --model swift-qwen4 abc1234
```

Result branch: `squash/<start7>-<end7>`. One `pi` call for the whole range:
the agent returns an ordered, disjoint cover of the input SHAs; groups of ≥ 2
get the literal message `wip`, singletons stay verbatim. Author dates come
from the earliest source commit, committer dates from the latest. A
single-commit range skips `pi` entirely. No lint runs here.

### Split, squash, then rewrite (wrapper)

```bash
commit-rebase --model swift-qwen4 HEAD~5 HEAD
commit-rebase --model swift-qwen4 --thinking high -v abc1234
```

Result branch: `rebase/<start7>-<end7>`. Intermediates `split/…` and
`squash/…` are left in place; the summary reports
`N original → M squash groups → K rewritten`.

### Clean up scratch branches

```bash
branch-cleanup            # delete them
branch-cleanup --dry-run  # list only (-n)
branch-cleanup -v
```

Deletes every local `split/*`, `squash/*`, `rewrite/*`, `rebase/*` branch (force `-D`, so
unmerged scratch work is discarded) **except the currently checked-out
branch**. Non-scratch branches are never touched. Detached HEAD → deletes all.
No `--model`, no `pi`, no `npx`. Exit codes: `0` ok, `1` git error, `2` usage.

### Insert gitmoji only

```bash
gitmoji-insert abc1234 <<< "feat(auth): add login endpoint"
gitmoji-insert --files src/i18n/en.json --header "feat: add de locale"
```

### Lint a message by hand

```bash
echo "feat(auth): :sparkles: add login endpoint" \
  | npx -y @commitlint/cli@21 --config scripts/commitlint.config.ts
```

## Verify, then adopt

Each command prints:

```text
branch: rewrite/abc1234-def5678
  <old-sha> <new-sha>
verify: git diff <END>..rewrite/abc1234-def5678   (must be empty)
review: git log --oneline <END>..rewrite/abc1234-def5678
```

HEAD is already on the result branch. When satisfied:

```bash
git reset --hard rewrite/abc1234-def5678
```

## Tests

```bash
npm test        # runs node --test on src/lib/*.test.ts (type stripping)
npm run typecheck
```

Requirements: Node ≥ 22.6 (`--experimental-strip-types` runs the `.ts` tests
directly, no build step).

## Layout

- `scripts/` — the four history commands, `branch-cleanup.ts`,
  `gitmoji-insert.ts`, `commitlint.config.ts`.
- `scripts/lib/` — shared git plumbing, range/args parsing, lint gateway, pi
  wrapper, split partition/pipeline logic, squash plan validation,
  branch-cleanup selection, package asset resolution, entrypoint check.
- `dist/` — compiled output (build artifact); `npm publish` ships this plus
  `system-prompts/` and the commitlint config.
- `tsconfig.json` — dev/typecheck config; `tsconfig.build.json` — emit config.
- `system-prompts/` — appended to the agent (`commit-rewrite.md`,
  `commit-split.md`, `commit-squash.md`). Keep in place.
- `docs/commit-scripts.md` — detailed reference.
