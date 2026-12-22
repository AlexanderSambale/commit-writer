# Commit Scripts — Usage

Rewrites commit messages in a git range to **conventional-commit + gitmoji**
format (`type(scope)?: :gitmoji: subject`) using a noninteractive `pi` agent.
History is rebuilt with `git commit-tree` plumbing onto a throwaway branch;
your current branch and working tree are never touched.

## What's in `scripts/`

| File | Role | Run as |
|---|---|---|
| `commit-writer.ts` | Orchestrator: generates + lints + rebuilds the range | `node scripts/commit-writer.ts …` |
| `gitmoji-check.ts` | Validates one header line against the gitmoji allowlist | `node scripts/gitmoji-check.ts "<header>"` |
| `commitlint.config.ts` | commitlint rules (type enum + header shape + body width + breaking footer) | loaded by `@commitlint/cli` |

All three are plain TypeScript run directly by Node — **no build step**.
Node ≥ 22.6 is required (native type stripping). This repo ships Node 26.

The generator depends on the prompt template at
`.pi/agent/prompts/commit-rewrite.md`; keep it in place.

## Prerequisites

- **Node ≥ 22.6** on `PATH`.
- **`pi`** on `PATH` (the generator shells out to it).
- **`git`** on `PATH`, run inside a git repo.
- **`npx`** able to fetch `@commitlint/cli@21` (cached after first run).

The orchestrator preflights all of these and fails fast with a clear message
if anything is missing.

## The message contract

Every rebuilt header must match:

```text
type(scope)?: :gitmoji: subject
```

- **type** — one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`,
  `test`, `build`, `ci`, `chore`, `revert`.
- **scope** — optional, one lowercase word `[a-z0-9-]+` in parentheses.
- **`!`** — only directly before the colon, for breaking changes.
- **gitmoji** — exactly one `:code:` from the allowlist in `gitmoji-check.ts`.
- **subject** — English, imperative mood, ≤ 72 chars, no trailing period.
- **body** — optional, after a blank line, lines ≤ 72 chars.

### Suggested type → gitmoji pairings

| type | common gitmoji |
|---|---|
| feat | `:sparkles:` `:rocket:` `:tada:` |
| fix | `:bug:` `:ambulance:` |
| docs | `:memo:` `:page_facing_up:` |
| style | `:art:` `:lipstick:` |
| refactor | `:recycle:` `:rewind:` |
| perf | `:zap:` `:chart_with_upwards_trend:` |
| test | `:white_check_mark:` `:test_tube:` |
| build | `:package:` `:truck:` |
| ci | `:green_heart:` |
| chore | `:wrench:` `:pencil2:` |
| revert | `:rewind:` `:poop:` |

The canonical allowlist lives in `gitmoji-check.ts` (`ALLOWED`). Read it if
unsure — an unknown code is rejected.

## `commit-writer.ts` — rewrite a range

```text
node scripts/commit-writer.ts --model <pattern> [--thinking <level>] <START> [END]
```

| Arg | Meaning |
|---|---|
| `--model <pattern>` | **Required.** Model passed to `pi`. No default. |
| `--thinking <level>` | Optional. Passed through to `pi`. |
| `<START>` | **Required.** Oldest commit to rewrite. Both ends inclusive. |
| `[END]` | Optional, defaults to `HEAD`. |

Behavior:

- **Single hash** (`START` only, no `END`) rewrites just that commit.
- **Root commit as `START`** is handled (rewrites history up to `END`).
- **Merge commit anywhere in range** → refused before any work
  ("linear history required").
- For each commit the agent generates a message, lints it
  (`@commitlint/cli` + `gitmoji-check.ts`), and retries with the lint errors
  fed back, **up to 3 rounds**. Exhausted → exit 1 with the offending commit
  and errors.
- Rebuilt commits preserve **author/committer identity and dates**; no signing.
- Result lands on a forced branch **`rewrite/<start7>-<end7>`**; `HEAD` stays
  where it is. Re-running is safe — the branch ref is overwritten.

Exit codes: `0` success · `1` runtime/preflight error · `2` usage or `--help`.

On success it prints the branch, an `old → new` SHA per commit, and verify
hints:

```text
branch: rewrite/abc1234-def5678
  <old-sha> <new-sha>
  ...
verify: git diff <END>..rewrite/abc1234-def5678   (must be empty)
review: git log --oneline <END>..rewrite/abc1234-def5678
```

Confirm the diff is empty, review the log, then adopt the branch yourself
(e.g. `git reset --hard rewrite/...` or merge it).

### Examples

```bash
# Rewrite the last 5 commits
node scripts/commit-writer.ts --model swift-qwen4 HEAD~5 HEAD

# Rewrite a single commit
node scripts/commit-writer.ts --model swift-qwen4 abc1234

# Rewrite from a tag to HEAD with extended thinking
node scripts/commit-writer.ts --model swift-qwen4 --thinking high v1.2.0 HEAD
```

## `gitmoji-check.ts` — validate one header

Standalone check of a single header line (not a whole message):

```bash
node scripts/gitmoji-check.ts "feat(auth): :sparkles: add login endpoint"
```

- Exit `0` → header is valid.
- Exit `1` → error on stderr (shape mismatch, unknown gitmoji code, or subject
  over 72 chars). This is the same check the repair loop feeds back to the
  agent.

## `commitlint.config.ts` — rules

Loaded by `@commitlint/cli` via jiti. Enforces:

- `type-enum` — the 11 conventional types above.
- `body-max-line-length` — 72.
- `breaking-requires-footer` — a `!` in the header requires a `BREAKING CHANGE:`
  (or `BREAKING-CHANGE:`) footer; a body bullet like `- Breaking:` does not count.
- A `parserPreset.headerPattern` matching the contract, so the message is
  parsed as `type / scope / breakmark / gitmoji / subject`.

You normally don't invoke this directly; `commit-writer.ts` runs commitlint
with `--config scripts/commitlint.config.ts`. To lint a message by hand:

```bash
echo "feat(auth): :sparkles: add login endpoint" \
  | npx -y @commitlint/cli@21 --config scripts/commitlint.config.ts
```

## Typical workflow

1. Make sure you're on the branch/range you want to rewrite.
2. Run `commit-writer.ts` with a model.
3. Check the printed `git diff <END>..rewrite/...` is empty and skim
   `git log --oneline`.
4. Adopt the rewritten branch when satisfied.

## Troubleshooting

- **`pi not found on PATH`** — install/expose the `pi` CLI.
- **`@commitlint/cli unavailable via npx`** — check network/npx; first run
  downloads it, later runs use the cache.
- **`linear history required`** — the range contains a merge commit; narrow the
  range to exclude it.
- **`START is not an ancestor of END`** — bad range; verify with `git log`.
- **`commit … failed lint after 3 rounds`** — inspect the errors; you can fix
  the message manually on the produced branch, or re-run with a stronger model.
- **`prompt template missing`** — restore
  `.pi/agent/prompts/commit-rewrite.md`.