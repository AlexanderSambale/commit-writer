# Commit Rewriter — Implementation Plan (0001)

Rewrite commit messages in a git range to `type(scope)?: :gitmoji: subject`
(conventional commits + gitmoji), via a noninteractive pi agent. History is
rebuilt with `commit-tree` plumbing on a new branch; the original branch and
working tree are never touched.

## Settled decisions

| # | Decision | Value |
|---|---|---|
| Shape | Wrapper script + prompt template, orchestrated via pi CLI flags | bash wrapper, `pi --print` |
| Range | Per-commit rewrite, one new message per commit | — |
| Apply | Always — new branch `rewrite/<start7>-<end7>`, original untouched | no checkout, no dirty check, no dry-run |
| Format | `type(scope)?: :gitmoji: subject`, scope optional free lowercase word | subject ≤ 72, optional body ≤ 72/line |
| Lint | commitlint (npx) for shape + `gitmoji-check.mjs` for allowlist | two checks in loop |
| Loop | Wrapper: generate → lint → on fail re-run pi with errors, max 3 rounds | — |
| Model | No default; `--model` required; optional `--thinking` passthrough | — |
| Mechanism | `git commit-tree` plumbing, linear history only (merge in range → refuse) | — |
| Range args | START required, END optional (default HEAD); both ends inclusive; single hash = that commit | — |
| pi flags | `--tools read,bash`, `-ne` (no extension), `--prompt-template` | pi runs `git show` itself |
| Placement | Repo-specific, repo root files | new prompt file |

## Files (repo root, except prompt)

```
commit-writer.sh          # bash wrapper, the whole orchestrator
gitmoji-check.mjs         # gitmoji allowlist check (canonical list lives here)
commitlint.config.mjs     # commitlint rules: type-enum + headerPattern
.pi/agent/prompts/commit-rewrite.md   # prompt template (new file)
```

`commit-writer.md` (old) left untouched.

## CLI

```
commit-writer.sh --model <pattern> [--thinking <level>] <START> [END]
```

- `--model` required (fail fast otherwise).
- END defaults to `HEAD`. `START..END` inclusive on both ends.
- Single argument = rewrite only that commit.

## Algorithm (commit-writer.sh)

1. **Validate**: args parsed; `--model` present; repo clean of concerns
   (no worktree interaction at all — plumbing only).
2. **Enumerate range**: `git rev-list --reverse START^..END`
   (if START is root commit: `git rev-list --reverse END`, root handled
   with empty parent). If any commit has >1 parent → exit 1, "linear
   history required".
3. **For each commit, oldest → first** (all messages generated first,
   chain built after — generation is independent per commit):
   - Input to pi: commit hash; pi runs `git show <hash>` via bash tool.
   - pi --print invocation:
     `pi --print --model "$MODEL" [--thinking "$T"] --tools read,bash -ne \
      --prompt-template .pi/agent/prompts/commit-rewrite.md "<task: hash>"`
   - Output = candidate message (subject + optional body).
4. **Lint pass** per candidate message:
   - `echo "$msg" | npx commitlint` (config: `commitlint.config.mjs`)
   - `node gitmoji-check.mjs "$subject"`
   - On failure: append lint errors to a follow-up pi run for that commit,
     max 3 rounds total per commit. Exhausted → exit 1 with the offending
     commit + errors.
5. **Build chain** with plumbing, oldest → first:
   - `new_parent` = previous new commit (or empty tree's commit for START's
     parent position — use `git mktree </dev/null` hash as root base parent
     only when START is the root commit).
   - `git commit-tree "$(git rev-parse $C^{tree})" -p "$new_parent"` with
     new message on stdin; export `GIT_AUTHOR_NAME/EMAIL/DATE` and
     `GIT_COMMITTER_NAME/EMAIL/DATE` from the original commit. No signing.
6. **Branch**: `git branch -f "rewrite/${START:0:7}-${END:0:7}" "$tip"`
   (force: re-runnable). HEAD stays on current branch.
7. **Report**: print new branch, per-commit `old → new` SHAs, and compare
   hints: `git diff <orig>..<branch>` (must be empty) and
   `git log --oneline <orig>..<branch>`.

## Prompt template (.pi/agent/prompts/commit-rewrite.md)

Single-purpose prompt: given a commit hash, run `git show <hash>`, then emit
ONE message: `type(scope)?: :gitmoji: subject`, optional body after blank
line. Rules embedded: the 11 conventional types, gitmoji usage guidance
(pointer: canonical allowlist in `gitmoji-check.mjs`), subject ≤ 72 chars,
body lines ≤ 72, English, imperative mood. No CLI-docs filler.

## Lint config

`commitlint.config.mjs`:
- `type-enum`: feat, fix, docs, style, refactor, perf, test, build, ci,
  chore, revert.
- `header-pattern`: `^(\w+)(\([a-z0-9-]+\))?!?: :[a-z0-9_+-]+: .{1,72}$`
  (type, optional scope, gitmoji code, subject).
- `body-max-line-length`: 72.
- `parser-preset` irrelevant — messages piped as text.

`gitmoji-check.mjs`: extracts `:code:` from subject, checks against the
embedded gitmoji list (extracted from the JSON in old `commit-writer.md`).
Exit 0/1 with error text for the repair loop.

## Repair loop (Q6a)

Per commit: round 1 generate → lint; fail → round 2 = pi re-run with prompt
+ previous candidate + lint errors; max 3. Deterministic, bounded, visible.

## Edge cases

- START = root commit: parentless base handled (empty-tree parent).
- END omitted → HEAD. START == END → single commit.
- Merge commit anywhere in range → refuse before any work.
- Re-run: branch ref forced, no stale state (plumbing writes dangling
  objects only; gc reclaims later).
- npx commitlint fetches once (~21.3.0); wrapper fails fast if unavailable.

## Acceptance checks

1. `commit-writer.sh` without `--model` → exit ≠ 0, usage message.
2. Range with a merge commit → exit ≠ 0, "linear history required".
3. On a scratch range: new branch exists, `git diff orig..branch` empty,
   every subject matches header-pattern, gitmoji codes in allowlist.
4. Author/committer identity + dates preserved on every rebuilt commit.
5. Deliberately bad generation (simulate) → repair loop retries ≤ 3, then
   fails with diagnostics.

## Out of scope (YAGNI)

Merge-commit rewriting, dry-run mode, dirty-worktree guard, scope
allowlist, default model, extensions, in-pi lint tool, commitlint custom
plugin.