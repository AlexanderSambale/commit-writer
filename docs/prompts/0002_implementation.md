# Commit Splitter — Implementation Plan (0002)

Split commits into atomic commits (one logical change per commit) and/or
rewrite commit messages, via a noninteractive pi agent. Three commands:
`commit-splitter.ts` (split only), `commit-writer.ts` (rewrite only, exists),
`commit-rebase.ts` (wrapper: splitter then writer). History rebuilt with
`git commit-tree` plumbing on a new branch; original branches untouched
(HEAD checked out to the produced branch, matching current `commit-writer.ts`
behavior).

Supersedes the range semantics in 0001 (inclusive START, single hash = `SHA^..HEAD`).

## Settled decisions

| # | Decision | Value |
|---|---|---|
| Q1 | Placement | standalone `scripts/commit-splitter.ts` |
| Q2 | Target | range; per-commit atomicity check; each commit kept-atomic or split into groups |
| Q3 | Grouping | model proposes semantic groups (guidance: code→tests→docs), file partition enforced exactly-once; `.md` is its own default bucket (extension-based `defaultGroups` hint in the task line) |
| Q4 | Granularity | file-level only (hunks out of scope); a rename is one indivisible unit — both paths are paired via `-M` name-status and must land in one group |
| Q5 | Agent call | one pi call per commit → JSON `{atomic, groups:[{files}]}` |
| Q6 | Degenerate | one group = accepted |
| Q7 | Apply | checkout produced branch (`split/…`, `rewrite/…`, `rebase/…`) |
| Q8 | Identity | author+committer+dates verbatim on every new commit |
| Q9 | Range | START inclusive; single hash = that commit; root handled |
| Q10 | Atomicity verification | agent judgment from diff only; "tests pass per intermediate commit" NOT verified; within-file mixing out of scope; documented caveat |
| Q11 | Lint gating | repair-round lint excludes gitmoji (`COMMIT_LINT_NO_GITMOJI=1`); `insertGitmoji` after repair passes; final full lint per message once |
| Q12 | Per-commit call | exactly one pi call per commit + repair retries |
| Q13 | Sharing | extract `scripts/lib/`; commit-writer and splitter import |
| Q14 | Messages | model-generated for every commit when rewriting |
| Q15 | Phase order | split decisions first (lint-free), then message rewrite phase; any failure aborts run |
| Q16 | Range fix | commit-writer code + docs fixed to inclusive; docs state single-hash semantics |
| Q17 | Module layout | `scripts/lib/`: `git.ts`, `lint.ts`, `generate.ts`, `range.ts` (public interfaces) |
| Q18 | Testing | full battery: node:test unit, fixture git repo, fake-pi e2e, fake-npx lint gateway, golden CLI output |
| Q19 | Range rules | two-arg: `START^..END`; **single hash `SHA` ≡ `SHA^..HEAD`** (NOT "that commit only"); root → parentless base; merge anywhere in selected commits → refuse |
| Q20 | Commands | three: `commit-splitter.ts`, `commit-writer.ts`, wrapper `commit-rebase.ts` |
| Q21 | Split-only messages | new split groups get literal `wip` (no index, no body) |
| Q22 | Wrapper | calls splitter then commit-writer (writer applies no splitting); both runnable separately |
| Q23 | Split-only lint | none — splitter runs no commitlint, no gitmoji-insert |
| Q24 | Names | `scripts/commit-splitter.ts`, `scripts/commit-writer.ts`, `scripts/commit-rebase.ts` |
| Q25 | Wrapper | writer runs over the split branch's full range, unchanged writer logic |
| Q26 | Branch naming | splitter `split/<start7>-<end7>`; writer `rewrite/<start7>-<end7>`; wrapper final `rebase/<start7>-<end7>` |
| Q27 | Intermediate branch | `split/…` left in place after wrapper finishes |
| Q28 | `wip` shape | literally `wip` for all split groups |
| Q29 | Range naming | `start7` = first new commit, `end7` = last new commit of range |
| Q30 | Wrapper handoff | writer receives hashes from splitter's structured result, not re-parsed args |
| Q31 | Reports | both phases print their reports; wrapper adds final summary |
| Q32 | Writer range | wrapper passes `first^..last` (e.g. `302^..023`) |
| Q33 | Handoff mechanism | in-process: wrapper calls splitter function, receives `{branch, commits:[{original, new:string[]}]}`; no stdout parsing |
| Q34 | Keep vs rewrite | model decides whether to rewrite already-conventional+valid commits |
| Q35 | Writer verbatim | per commit, model may return the existing message unchanged |
| Q36 | Still processed | unchanged messages still pass gitmoji-insert + lint (idempotent) |
| Q37 | Validity checklist | rules already in `commit-rewrite.md`; append "may keep unchanged" clause |
| Q38 | Splitter output messages | split groups = `wip`; kept atomic commits = original message verbatim |
| Q39 | Splitter prompt | message-free: JSON `{atomic, groups:[{files}]}` only |
| Q40 | Splitter repair loop | validation failures (missing/duplicate/unknown file, empty group, JSON parse) → pi retry, max 3, abort on exhaustion |
| Q41 | Splitter prompt file | `system-prompts/commit-split.md` |

## Files

```text
scripts/commit-splitter.ts        # split-only (new)
scripts/commit-writer.ts          # rewrite-only (existing; refactored to lib + inclusive range)
scripts/commit-rebase.ts          # wrapper: splitter → writer (new)
scripts/lib/git.ts                # git(), spawn helpers, repo root, hasCommand
scripts/lib/range.ts              # inclusive range resolution, single-hash, root, merge check
scripts/lib/lint.ts               # lintCheck(), gitmoji-insert gateway, COMMIT_LINT_NO_GITMOJI
scripts/lib/generate.ts           # pi wrapper, stripFences, repair loop
scripts/lib/*.test.ts             # node:test unit + fixture + fake-pi tests (Q18b)
scripts/commitlint.config.ts      # env-gated gitmoji-shape (Q11)
system-prompts/commit-split.md    # splitter prompt (new)
system-prompts/commit-rewrite.md  # append "keep unchanged if valid" clause (Q35/Q37)
docs/commit-scripts.md            # add splitter/rebase, fix range + single-hash + HEAD docs
docs/prompts/0002_implementation.md  # this file
```

## CLI

```text
commit-splitter.ts --model <pattern> [--thinking <level>] [-v] <START> [END]
commit-writer.ts   --model <pattern> [--thinking <level>] [-v] <START> [END]
commit-rebase.ts   --model <pattern> [--thinking <level>] [-v] <START> [END]
```

Range: `START` inclusive. Two-arg → `START^..END`. Single hash → `SHA^..HEAD`.
Root commit as START → parentless base (`git rev-list --reverse END` path).
Merge commit in selected commits → exit 1 "linear history required".
Exit codes: 0 success · 1 runtime · 2 usage.

## `scripts/lib/` interfaces

- `git.ts`: `git(args, opts?): string` (fails fast), `hasCommand`, `repoRoot`, `changedFiles(sha)`.
- `range.ts`: `resolveRange(start, end?) -> { sha, parentRows: {sha, parent}[] }`
  — implements inclusive rules + merge check; used by writer, splitter, wrapper.
- `lint.ts`: `lintCheck(msg, { gitmoji: boolean }): Result` — sets
  `COMMIT_LINT_NO_GITMOJI=1` when `gitmoji: false`. Config rule reads the env
  var and disables only `gitmoji-shape`.
- `generate.ts`: `stripFences`, `runPi(hash, context, {prompt, model, thinking, tools})`,
  `repairLoop(attemptFn, maxRounds)` — same shape as current loop.
- Each module exports interfaces for its public surface.

## Splitter algorithm

1. Parse args; preflight (`pi`, `node`, `git`, prompts, commitlint not needed —
   no lint in splitter).
2. Resolve range (shared helper). Refuse merges.
3. Per commit (oldest first), phase 1 only:
   - pi call: `--print --model … --tools read,bash -ne --append-system-prompt
     system-prompts/commit-split.md` with task = `Split decision for commit <hash>`.
   - Expect raw JSON `{atomic: bool, groups: [{files: string[]}]}` (fences stripped).
   - Validate: `atomic: true` → keep; else every changed file appears in exactly
     one group, groups non-empty, no unknown files. Failure → repair round with
     context file (previous output + errors), max 3, abort on exhaustion.
4. Build chain (oldest → first):
   - `atomic: true` (or single group covering all files) → one commit: same tree,
     original message verbatim.
   - Split → one commit per group: tree = parent tree + group's blobs from the
     original commit (temp index: `read-tree <parent>`, `update-index --cacheinfo`
     per file from original tree, `write-tree`); message literally `wip`.
   - Identity/dates env vars verbatim from original commit (Q8).
5. Branch `split/<first7>-<last7>` forced; checkout. Verify: optional
   `git diff` check of final tree vs original END tree must be empty.
6. Print report: branch, per original commit `old → new…` with split annotation
   (`1→3`), list of kept commits with original messages.
7. Return structured result `{branch, commits:[{original, new:string[]}]}` for
   in-process use; CLI `main()` wraps this.

## Writer changes

- Refactor: move `git`, `lintCheck`, `stripFences`, pi wrapper, range logic to
  `scripts/lib/` (Q17); behavior otherwise unchanged except inclusive range
  (Q9/Q16) and single-hash = `SHA^..HEAD` (Q19/Q30).
- Repair rounds: `lintCheck(msg, {gitmoji:false})`; after pass →
  `insertGitmoji(msg, files)` → one final full lint (`{gitmoji:true}`); full-lint
  failure feeds back into the repair loop (bounded by max 3 rounds).
- `system-prompts/commit-rewrite.md`: append clause — "If the existing commit
  message already satisfies every rule above and is good, you may output it
  unchanged." (Q35a/Q37b). Unchanged messages still pass gitmoji-insert + lint
  (Q36a).
- Writer output: branch `rewrite/<start7>-<end7>` (existing naming).

## Wrapper `commit-rebase.ts`

1. Parse args; derive range from original repo.
2. In-process: call splitter (Q33c) → `{branch, commits}`.
3. Derive writer range: `first` = first new sha of first commit, `last` = last
   new sha of last commit → writer called with exact range `first^..last`
   (Q32). Root-commit edge: exact-range interface (no `^` available) — writer
   accepts explicit `{from, to}` internals.
4. Run writer on `split/...` branch (writer checks out its own `rewrite/...`;
   wrapper renames/moves final ref to `rebase/<start7>-<end7>` and checks it
   out; `split/...` branch left in place per Q27).
5. Print both reports (Q31a) + final summary: `branch: rebase/…`, verify hints.
   Any phase failure aborts with exit 1.

## Lint config change

`scripts/commitlint.config.ts`: `gitmoji-shape` rule reads
`process.env.COMMIT_LINT_NO_GITMOJI === '1'` → skip the rule (return `[true,'']`).
commit-writer/splitter paths that lint pre-insertion set the var via
`lintCheck` options; final full lint runs without it. Existing manual usage
unaffected (env unset).

## Splitter prompt (`system-prompts/commit-split.md`)

- Role: commit atomicity planner (not a message writer).
- Atomic definition: one logical unit; leaves codebase working; doesn't mix
  concerns.
- Task: run `git show <hash>`; decide whether the commit is atomic; if not,
  partition its changed files into semantic groups (typical: code, tests, docs;
  order groups in dependency order).
- Output: raw JSON only: `{"atomic": true}` or
  `{"atomic": false, "groups": [{"files": ["a.ts"]}, ...]}`. No fences, no
  commentary. Never invent or omit files — the partition must cover exactly the
  commit's changed paths.
- Repair round: previous candidate + validation errors in context file.

## Tests (Q18b)

- Unit (node:test): `stripFences`, range parsing (inclusive/root/single-hash
  strings), partition validator, `insertGitmoji` table-driven cases,
  exact-range helper.
- Fixture git repo in temp dir: inclusive range resolution, root commit,
  merge refusal, commit-tree identity/date preservation, tree-diff-empty
  invariant, file-level split tree construction.
- Fake `pi` shim on PATH (fake JSON/messages): splitter repair loop (invalid
  partition → corrected), max-3 abort, atomic-keep path, wrapper end-to-end
  (split → writer → `rebase/…`), ordering (gitmoji after repair).
- Fake `npx` or env-injected lint result: lint-fail → repair loop; gitmoji
  gate honored.
- Golden CLI output shape: report lines, `(1→3)` annotation, verify hints.
- Run: `node --test scripts/lib/*.test.ts` (and e2e files).

## Edge cases

- Root commit as START: parentless base; split groups become parent chain from
  rootless parent (first group's parent = empty; subsequent = previous).
- Single hash: `SHA^..HEAD` — rewrites/splits everything from SHA to HEAD.
- Empty split range → `range is empty` error (writer precedent).
- Merge commit anywhere in selected range → refuse.
- Re-run: branch refs forced; dangling objects reclaimed by gc.
- Splitter sees no lint: partition validity is the only gate.
- Kept commits in split output retain original message verbatim — may be
  non-conventional; report flags them; run `commit-writer.ts` (or wrapper) to
  normalize.

## Acceptance checks

1. Splitter on a mixed commit (code+test+docs files) → `split/…` branch with 3
   commits, messages `wip`, final tree == original, identity/dates preserved.
2. Atomic commit → 1 commit, original message verbatim, tree unchanged.
3. Invalid partition from pi → retry ≤ 3, then abort with diagnostics.
4. Writer over split branch rewrites all messages (incl. `wip`) with
   gitmoji+conventional; final lint passes; `rewrite/…` branch.
5. Wrapper on mixed range → `rebase/…` branch containing split+rewritten commits;
   `split/…` still present.
6. Range contract: single hash = `SHA^..HEAD`; two-arg inclusive; merge refused;
   root start works.
7. `COMMIT_LINT_NO_GITMOJI=1` disables only `gitmoji-shape`; final lint with
   gitmoji enforced.
8. All test suites pass; manual smoke on repo history matches 0001 checks.

## Out of scope (YAGNI)

Hunk-level splits, execution-based atomicity verification (tests pass per
intermediate commit), scope allowlist, default model, extensions, interactive
mode, merge-commit rewriting, dirty-worktree guard, dry-run.
