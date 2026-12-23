# Commit Scripts — Usage

Four commands, all driven by a noninteractive `pi` agent and rebuilding
history with `git commit-tree` plumbing onto a new branch (the original branch
is untouched; HEAD is checked out to the produced branch):

- **`commit-splitter.ts`** — split commits into atomic commits (file-level),
  splitting only; no lint, split groups get the literal message `wip`.
- **`commit-squash.ts`** — squash and reorder commits: one plan per range
  (ordered, disjoint cover of the input SHAs); no lint, squashed groups get
  the literal message `wip`, singletons keep their message verbatim.
- **`commit-writer.ts`** — rewrite commit messages to **conventional-commit +
gitmoji** format (`type(scope)?: :gitmoji: subject`).
- **`commit-rebase.ts`** — wrapper: splitter → squash → writer, producing
  `rebase/…`.

## Install

The package ships compiled JavaScript and exposes one binary per command:

```bash
npm install -g commit-scripts   # or: npm install --save-dev commit-scripts
```

```text
commit-splitter   commit-squash   commit-writer
commit-rebase     branch-cleanup  gitmoji-insert
```

The binaries resolve their assets (system prompts, commitlint config) from
the installed package, so they work from any git repo regardless of cwd.

## What's in `scripts/`

| File | Role | Run as |
|---|---|---|
| `commit-splitter.ts` | Split a range into atomic commits (file-level partition) | `commit-splitter …` |
| `commit-squash.ts` | Squash/reorder commits: ordered group plan per range | `commit-squash …` |
| `commit-writer.ts` | Rewrite messages: generate + insert gitmoji + lint + rebuild | `commit-writer …` |
| `commit-rebase.ts` | Wrapper: splitter → squash → writer → `rebase/…` | `commit-rebase …` |
| `gitmoji-insert.ts` | Rule-based gitmoji insertion into one header (last step, no model) | `gitmoji-insert <SHA> < message.txt` |
| `branch-cleanup.ts` | Delete leftover `split/`, `squash/`, `rewrite/`, `rebase/` branches | `branch-cleanup [--dry-run] [-v]` |
| `commitlint.config.ts` | commitlint rules (type enum + header shape + body width + breaking footer) | loaded by `@commitlint/cli` |
| `lib/git.ts` | Shared git plumbing, process helpers, repo root, identity | imported |
| `lib/range.ts` | Inclusive range resolution, single-hash, root, merge check | imported |
| `lib/lint.ts` | commitlint gateway, header repair, `COMMIT_LINT_NO_GITMOJI` gate | imported |
| `lib/generate.ts` | pi wrapper, `stripFences`, repair loop | imported |
| `lib/split.ts` | Split-decision parse + partition validator | imported |
| `lib/squash.ts` | Squash-plan parse + coverage/rename validator | imported |
| `lib/pipeline.ts` | Per-group tree construction (`read-tree` + `--cacheinfo`) | imported |
| `lib/args.ts` | Shared CLI flag parsing | imported |
| `lib/paths.ts` | Package asset resolution (`system-prompts/`, commitlint config) | imported |
| `lib/is-main.ts` | Entrypoint check (works through npm bin symlinks) | imported |

Sources are TypeScript; `npm run build` compiles them to `dist/` (Node ≥ 22.6
runs the sources directly with native type stripping, so no build is needed for
development). This repo ships Node 26.

The writer appends `system-prompts/commit-rewrite.md`, the splitter
`system-prompts/commit-split.md` and the squasher
`system-prompts/commit-squash.md` to the agent via
`pi --append-system-prompt`; keep all three in place.

## Prerequisites

- **Node ≥ 22.6** on `PATH`.
- **`pi`** on `PATH` (the generator shells out to it).
- **`git`** on `PATH`, run inside a git repo.
- **`npx`** able to fetch `@commitlint/cli@21` (cached after first run) —
  needed by the writer and the wrapper; the splitter and squasher run no lint.

The `commit-writer` orchestrator preflights all of these and fails fast
with a clear message if anything is missing.

## Range semantics

All four commands take the same range arguments:

```text
--model <pattern> [--thinking <level>] [-v] <START> [END]
```

(`commit-squash.ts` accepts no `-v` — its diffs are always shown to the
agent.)

- **`START` is inclusive.** Two args → `START^..END` (END inclusive).
- **A single hash** means `SHA^..HEAD` — rewrite from `SHA` through `HEAD`
  (not "that commit only").
- **Root commit as `START`** → parentless base; the first rebuilt commit has
  no parent.
- **Merge commit anywhere in the selected commits** → exit 1,
  `linear history required`.
- An empty range → `range is empty`.

With `-v` (writer/wrapper), each commit also prints the gitmoji decision to
stderr: the chosen code, why it won (`override` | `existing` | `scored` |
`default`), and 3 candidates with their totals — e.g.
`commit-writer: <sha> gitmoji :memo: (scored) — *:memo: 11, :white_check_mark: 7, :hammer: 7`.
The `*` marks the chosen winner; a near-tie inside `THRESHOLD_MARGIN` can
outrank a higher score by rule order, so the winner is first, not necessarily
the max score. The board always carries 3 entries: the chosen code first, then
the next-highest scores (threshold ignored, so a near-miss is visible), then
unscored rule codes padded at score `0`.

On `default` the zero padding is dropped (`score 0` is a sentinel, not a
measurement, so it must not read as a ranking): only scored near-misses are
named — `gitmoji :sparkles: (default) — no candidate cleared threshold; scored:
:hammer: 3`, or `scored: none` when nothing in the rule table matched.

## The message contract

Every rebuilt header must match:

```text
type(scope)?: :gitmoji: subject
```

- **type** — one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`,
  `test`, `build`, `ci`, `chore`, `revert`.
- **scope** — optional, one lowercase word `[a-z0-9-]+` in parentheses.
- **`!`** — only directly before the colon, for breaking changes.
- **gitmoji** — exactly one `:code:`, inserted by `gitmoji-insert.ts` (never written by the model).
- **subject** — English, imperative mood, first word starts with a capital letter, ≤ 72 chars, no trailing period.
- **body** — optional, after a blank line, lines ≤ 72 chars.

### How the gitmoji is chosen

`gitmoji-insert.ts` scores every candidate and picks the highest:

| order | signal | gitmoji |
|---|---|---|
| 1 | `type: revert` | `:rewind:` (hard override) |
| 2 | `!` in the header | `:boom:` (hard override) |
| 3 | a `:code:` already in the subject | kept when its score ≥ threshold |
| 4 | weighted score: changed paths + message regexes | highest total ≥ `GITMOJI_THRESHOLD` (5) |
| 5 | type default | `feat`→`sparkles`, `fix`→`bug`, `docs`→`memo`, `style`→`art`, `refactor`→`recycle`, `perf`→`zap`, `test`→`white_check_mark`, `build`→`package`, `ci`→`green_heart`, `chore`→`wrench` |

Scored signals accumulate — a diff touching `scripts/` + docs + tests adds all
three scores, so no single directory owns the result. Within `THRESHOLD_MARGIN`
(2) of the top, table order breaks ties; generic catch-alls (`:wrench:` on any
config file) rank last. Below the threshold the type default wins.

With `-v`, the writer prints the decision and 3 scored candidates per
commit to stderr (see Range semantics).

| paths | gitmoji | path weight | message clues (weight) |
|---|---|---|---|
| `.gitignore` | `:see_no_evil:` | 8 | — |
| `LICENSE` / `COPYING` / `NOTICE` | `:page_facing_up:` | 8 | — |
| `.sops.yaml`, `*.pem`, `*.key`, `secrets/`, `.env*` | `:closed_lock_with_key:` | 9 | — |
| `migrations/` | `:card_file_box:` | 9 | `migrate*`, `schema migration` (6) |
| `*.snap`, `__snapshots__/` | `:camera_flash:` | 8 | — |
| `.github/workflows/` | `:construction_worker:` | 6 | `ci`, `pipeline`, `workflow` (6) |
| CI configs (`.github/workflows/`, `.circleci/`, `.gitlab-ci.yml`) | `:green_heart:` | 6 | `fix … ci/build/pipeline` (6) |
| lockfiles (`package-lock.json`, `flake.lock`, `go.sum`, …) | `:pushpin:` | 8 | `bump`, `pin`, `lock`, `deps`, `upgrade` (5) |
| `Dockerfile`, `compose.yml`, `flake.nix`, `*.tf`, `k8s/`, `helm/` | `:bricks:` | 8 | `docker`, `container`, `deploy`, `infra`, `terraform` (6) |
| `i18n/`, `locales/`, `*.po`, `*.pot` | `:globe_with_meridians:` | 8 | `i18n`, `locale`, `translate`, `localize` (6) |
| `*.d.ts`, `types/` | `:label:` | 6 | `type`, `typing`, `type definition` (5) |
| `tests/`, `*.test.*`, `*.spec.*`, `test_*.py` | `:white_check_mark:` | 7 | `test`, `spec`, `coverage`, `assert` (6) |
| `*.md`, `docs/`, `README` | `:memo:` | 6 | `doc`, `documentation`, `readme` (5) |
| `scripts/`, `bin/` | `:hammer:` | 3 | `script`, `tooling`, `cli`, `bin`, `bootstrap` (4) |
| — | `:bug:` | 0 | `fix`, `bug`, `crash`, `regression` (6) |
| — | `:zap:` | 0 | `perf`, `optimize`, `latency`, `speed up`, `faster` (6) |
| — | `:cleaning:` | 0 | `cleanup`, `tidy`, `lint`, `whitespace`, `dead code` (5) |
| any config file (`*.json`, `*.yaml`, `*.toml`, `*config*`) | `:wrench:` (wildcard) | 2 | — |

`scripts/` (`:hammer:`) weight 3 and config weight 2 both sit below the
threshold of 5: a mixed diff that merely touches a script or a `*.json` no
longer gets labeled by that path alone.

## `commit-writer.ts` — rewrite a range

```text
commit-writer --model <pattern> [--thinking <level>] [-v] <START> [END]
```

| Arg | Meaning |
|---|---|
| `--model <pattern>` | **Required.** Model passed to `pi`. No default. |
| `--thinking <level>` | Optional. Passed through to `pi`. |
| `-v` | Optional. Echo each accepted message to stdout (plus the gitmoji scoreboard on stderr). |
| `<START>` | **Required.** Oldest commit to rewrite. Both ends inclusive. |
| `[END]` | Optional, defaults to `HEAD`. |

Behavior:

- **Single hash** (`START` only, no `END`) = `SHA^..HEAD`: rewrites from that
  commit through `HEAD`, not just that commit.
- **Root commit as `START`** is handled (rewrites history up to `END`).
- **Merge commit anywhere in range** → refused before any work
  ("linear history required").
- For each commit the agent generates a message, `gitmoji-insert.ts` adds the
  gitmoji by rules, commitlint lints the result, and the loop retries with the
  lint errors fed back, **up to 3 rounds**. Exhausted → exit 1 with the
  offending commit and errors. The pre-insertion lint skips the gitmoji rule
  (`COMMIT_LINT_NO_GITMOJI=1`); after insertion the message is linted in full.
  A full-lint failure feeds back into the same repair loop.
- Rebuilt commits preserve **author/committer identity and dates**; no signing.
- Result lands on a forced branch **`rewrite/<start7>-<end7>`**; HEAD is
  checked out to it. Re-running is safe — the branch ref is overwritten.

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
# Rewrite the last 5 commits (both ends inclusive)
commit-writer --model swift-qwen4 HEAD~5 HEAD

# Rewrite from abc1234 through HEAD (single hash = SHA^..HEAD)
commit-writer --model swift-qwen4 abc1234

# Rewrite from a tag to HEAD with extended thinking
commit-writer --model swift-qwen4 --thinking high v1.2.0 HEAD
```

## `commit-splitter.ts` — split a range into atomic commits

```text
commit-splitter --model <pattern> [--thinking <level>] [-v] <START> [END]
```

One `pi` call per commit: the agent inspects `git show <hash>` and returns
`{"atomic": true}` or `{"atomic": false, "groups": [{"files": […]}, …]}`.
The partition must cover the commit's changed files exactly once (file-level
only, no hunks). An invalid answer is fed back with the validation errors,
**up to 3 rounds**, then the run aborts.

- **Kept** (`atomic: true` or a single group): same tree, original message
  verbatim.
- **Split**: one commit per group, message literally `wip`, groups in the
  agent's dependency order. Each group's tree = parent tree + that group's
  blobs from the original commit.
- **No lint runs here.** Kept messages may be non-conventional; run
  `commit-writer.ts` (or the wrapper) to normalize.
- Identity and dates are preserved verbatim on every new commit.
- Result lands on a forced branch **`split/<start7>-<end7>`**, HEAD checked out.
- The report prints `old → new…` per commit with a `(1→N)` annotation for a
  split, and lists the kept commits.

```text
branch: split/abc1234-def5678
  abc1234 → 1111111 2222222 3333333 (1→3)
kept commits (message verbatim): def5678
verify: git diff def5678..split/abc1234-def5678 (must be empty)
```

## `commit-squash.ts` — squash and reorder a range

```text
commit-squash --model <pattern> [--thinking <level>] <START> [END]
```

**One `pi` call for the whole range** (a global view is needed to reorder).
The agent sees every commit of the range: SHA, message, name-status table
(renames shown as pairs) and the **full `git show` diff** — diffs are never
truncated. It returns an ordered plan:

```json
{"commits": [["<sha>", "<sha>"], ["<sha>"]]}
```

The plan must cover every input SHA **exactly once**, in non-empty groups,
and must not tear a rename pair across groups. Invalid answers are fed back
with the validation errors, **up to 3 rounds**, then the run aborts (exit 1).

- **Group of ≥ 2**: one commit, message literally `wip`.
- **Singleton**: message verbatim.
- **Identity/dates**: author from the group's earliest source commit,
  committer from its latest source commit (Q6/Q11).
- **Trees**: each output commit uses the tree of its latest source commit;
  parent = previous output commit. The final tree is verified equal to
  `END` (`treeDiffEmpty`).
- Reordering invents no dates: a moved singleton keeps its own identity and
  dates; a moved group takes its sources' earliest/latest.
- **No lint runs here** (the writer owns messages).
- A **single-commit range** skips `pi` entirely and still rebuilds + reports
  (uniform flow).
- Result lands on a forced branch **`squash/<start7>-<end7>`**, HEAD checked out.

Report shape:

```text
branch: squash/abc1234-def5678
  abc1234 def5678 → 1111111 (2→1)
  2222222 → 3333333
verify: git diff def5678..squash/abc1234-def5678 (must be empty)
review: git log --oneline def5678..squash/abc1234-def5678
```

## `commit-rebase.ts` — split, squash, then rewrite (wrapper)

```text
commit-rebase --model <pattern> [--thinking <level>] [-v] <START> [END]
```

Runs the three phases in-process: splitter → squasher → writer. Each phase
consumes the previous one's structured result (`first^..last` range handoff,
root-aware) — no stdout parsing. All three print their own reports; the
wrapper adds a summary and counts
`N original → M squash groups → K rewritten`. Any failure aborts with exit 1.

- Final branch: **`rebase/<start7>-<end7>`**, HEAD checked out.
- The intermediates **`split/…`** and **`squash/…`** are left in place.
- The writer runs over the squash branch's full range with unchanged writer
  logic (every message, including `wip`, is rewritten and linted).
- Removing scratch branches afterwards: `branch-cleanup.ts` covers `split/`,
  `squash/`, `rewrite/` and `rebase/`.

## `gitmoji-insert.ts` — insert the gitmoji (last step)

Deterministic post-processing: the model never picks a gitmoji, the script does.
It strips any `:code:` the model did emit and writes exactly one computed code,
so the step is idempotent and safe to re-run.

```bash
# from a commit: paths come from git, message on stdin
gitmoji-insert abc1234 <<< "feat(auth): add login endpoint"
# feat(auth): :sparkles: Add login endpoint

# without git
gitmoji-insert --files src/i18n/en.json --header "feat: add de locale"
# feat: :globe_with_meridians: add de locale
```

- Exit `0` → message with gitmoji on stdout; body preserved verbatim.
- Exit `1` → git error; exit `2` → usage.
- A header it cannot parse is passed through untouched, so commitlint — not
  this script — reports the shape error to the repair loop.
- It does not repair header shape: a colonless `feat add login` is the linter's
  business (`lib/lint.ts` normalises it before commitlint parses).

## `commitlint.config.ts` — rules

Loaded by `@commitlint/cli` via jiti. Extends `@commitlint/config-conventional`
— required, because without a parser preset commitlint v21 parses nothing
(`type`/`scope`/`subject`/`notes` all null) and every rule passes silently.
Enforces:

- `type-enum` — the 11 conventional types above.
- `body-max-line-length` — 72.
- `breaking-requires-footer` — a `!` in the header requires a `BREAKING CHANGE:`
  (or `BREAKING-CHANGE:`) footer; a body bullet like `- Breaking:` does not count.
  commitlint v21 exposes no `breakmark` field, so the marker is read off the
  header and the footer is scanned in the raw message: the conventional preset
  synthesizes a breaking note from the header `!` alone, so `parsed.notes`
  cannot tell whether a footer was written.
- `gitmoji-shape` — header must read `type(scope)?: :gitmoji: subject`. commitlint
  v21 ignores an object-form `parserPreset.headerPattern`, so the shape is an
  explicit rule instead.
- `subject-capital` — the first word of the subject (after the gitmoji) starts
  with a capital letter: `feat(auth): :sparkles: Add login`, not `add login`.

**`COMMIT_LINT_NO_GITMOJI=1`** disables only the `gitmoji-shape` check (used
by the writer's pre-insertion lint; `lib/lint.ts` sets it per `lintCheck`
option). Manual usage is unaffected (env unset).

`lib/lint.ts`'s `filterLintErrors` strips commitlint boilerplate from the error
text handed to the repair loop: the `--- input ---` echo block, the
`found N problems, M warnings` summary, and the `Get help:` line. Only the rule
violation lines survive.

`lib/lint.ts`'s `repairHeader` normalises the message the writer hands over:
a colonless header (`feat add login`, `feat(auth) add login`,
`feat(auth)! add login`) gets its `:` inserted before commitlint parses it, so
commitlint reports real violations instead of `subject-empty` + `type-empty`
(the colonless header parses as one empty type and an empty subject). Only a
known conventional type is repaired; a prose line is left alone so commitlint
rejects it, and the body is never touched. `lintMessage` lints the repaired
text and hands that same text back for the rest of the pipeline (the writer's
pre-insertion lint, then `gitmoji-insert.ts`).

You normally don't invoke this directly; `commit-writer.ts` runs commitlint
with `--config scripts/commitlint.config.ts`. To lint a message by hand:

```bash
echo "feat(auth): :sparkles: Add login endpoint" \
  | npx -y @commitlint/cli@21 --config scripts/commitlint.config.ts
```

## Typical workflow

1. Make sure you're on the branch/range you want to rewrite.
2. Run `commit-writer.ts` (rewrite only), `commit-splitter.ts` (split only),
   `commit-squash.ts` (squash/reorder only), or `commit-rebase.ts` (split,
   squash, then rewrite) with a model.
3. Check the printed `git diff <END>..<branch>` is empty and skim
   `git log --oneline`.
4. Adopt the produced branch when satisfied (HEAD is already on it).

## Troubleshooting

- **`pi not found on PATH`** — install/expose the `pi` CLI.
- **`@commitlint/cli unavailable via npx`** — check network/npx; first run
  downloads it, later runs use the cache.
- **`linear history required`** — the range contains a merge commit; narrow the
  range to exclude it.
- **`START is not an ancestor of END`** — bad range; verify with `git log`.
- **`commit … failed lint after 3 rounds`** — inspect the errors; you can fix
  the message manually on the produced branch, or re-run with a stronger model.
- **`system prompt missing`** — restore `system-prompts/commit-rewrite.md`
  (writer) or `system-prompts/commit-split.md` (splitter).
- **`failed after 3 rounds`** (splitter) — the agent's partitions kept failing
  validation; re-run with a stronger model.

## Caveats

- Atomicity is the agent's judgment from the diff only; **"tests pass per
  intermediate commit" is NOT verified**.
- Splits are **file-level only** (hunks out of scope); a file that mixes
  concerns cannot be divided.
- Kept commits in splitter output keep their original message and may be
  non-conventional — the splitter runs no commitlint.