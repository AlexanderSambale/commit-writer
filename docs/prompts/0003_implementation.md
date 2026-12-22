# Commit Squasher — Implementation Plan (0003)

New script `scripts/commit-squash.ts`: squash and reorder commits, running
between splitter and writer. The agent proposes one plan per range — an
ordered, disjoint cover of input commit SHAs; the script rebuilds history with
`git commit-tree` plumbing. Also wired into `commit-rebase.ts` as the middle
stage: splitter → squash → writer.

Supersedes nothing; extends the 0002 pipeline.

## Settled decisions

| # | Decision | Value |
| --- | --- | --- |
| Q1 | Integration | standalone `scripts/commit-squash.ts` AND wired into `commit-rebase.ts` as middle stage, in-process |
| Q2 | Input | same range CLI `--model <pattern> [--thinking <level>] <START> [END]`; acts on checked-out branch; wrapper passes split branch explicitly via `opts.range`-style handoff |
| Q3 | Primitive | one plan per range = ordered final commit list (squash groups); no separate reorder/squash passes |
| Q4 | Granularity | ONE pi call for the whole range (global view needed); repair loop max 3 rounds, abort exit 1 |
| Q5 | Validation | exactly-once coverage of input SHAs, no empty groups, no unknown SHAs, final tree == range-end tree (`treeDiffEmpty`); group message literal `wip`, singleton message verbatim; no lint |
| Q6/Q11 | Identity/dates | group: author identity+date from earliest source, committer identity+date from latest source; singletons verbatim; reorder invents no dates |
| Q7 | Branch | `squash/<start7>-<end7>`, forced, checked out, left in place as intermediate; added to `branch-cleanup.ts` patterns |
| Q8 | Prompt | new `system-prompts/commit-squash.md`, appended via `--append-system-prompt`; preflight checks existence |
| Q9 | Plan shape | `{"commits": [["a","b"],["c"]]}` — SHA arrays only; no rationale field |
| Q10 | Agent input | per commit: SHA, message, name-status table (renames as pairs), **full `git show` diff, always** |
| Q12 | Rename safety | group containing only one side of a rename pair → invalid → repair round (same rule as splitter) |
| Q13 | Layout | `scripts/lib/squash.ts` (parse plan + validate); orchestrator exports `runSquash(opts)` for wrapper use |
| Q14 | Single-commit range | skip pi entirely; still rebuild + print report (uniform flow) |
| Q15 | Plan doc | `docs/prompts/0003_implementation.md` |
| Q16 | `-v` | dropped from squash CLI (diffs always on) |
| Q17 | Diff cap | none; fail loudly if pi rejects (context overflow) |

Assumptions (recorded, not asked):

- Exit codes 0/1/2 (usage/runtime split, same as siblings).
- No lint, no gitmoji-insert, no npx preflight in squash (writer owns messages).
- Wrapper summary counts original → squash groups → rewritten; intermediates
  `split/…` and `squash/…` both left in place; final `rebase/…`.
- Report format mirrors splitter: branch line, `old → new…` per input commit
  with `(N→1)` annotation for squashes, verify hint.
- Docs updated: `docs/commit-scripts.md` + `README.md` (new command section,
  wrapper flow, cleanup list).

## Files

```text
scripts/commit-squash.ts            # orchestrator (new): preflight, pi call, rebuild, report
scripts/lib/squash.ts               # plan parse + validation (new)
scripts/commit-rebase.ts            # wrapper: insert squash stage between splitter and writer
scripts/lib/branch-cleanup.ts       # add squash/ to deletion patterns
scripts/lib/e2e.test.ts             # squash e2e cases
scripts/lib/squash.test.ts          # unit tests for plan parse/validation (new)
system-prompts/commit-squash.md     # agent prompt (new)
docs/commit-scripts.md              # document squash + 3-stage wrapper
README.md                           # command table + CLI example
docs/prompts/0003_implementation.md # this file
```

## CLI

```text
commit-squash.ts --model <pattern> [--thinking <level>] <START> [END]
```

No `-v`. Range semantics identical to siblings: START inclusive; two args →
`START^..END`; single hash → `SHA^..HEAD`; root START → parentless base; merge
in range → exit 1 `linear history required`; empty range → exit 1.

## `scripts/lib/squash.ts`

```ts
export interface SquashPlan { commits: string[][] }          // ordered groups of input SHAs

export function parsePlan(raw: string): SquashPlan            // stripFences + JSON.parse
export function validatePlan(plan: SquashPlan, input: CommitInfo[], renames: RenamePair[]): string[]
  // returns error list; empty = valid
```

`CommitInfo`: `{ sha, message, changes: Change[] }` for the range (oldest
first). `RenamePair`: paths paired from `-M` name-status.

Validation rules (each an error string fed to the repair loop):

1. Every input SHA appears exactly once across groups (missing/duplicate/unknown).
2. No empty group.
3. Rename integrity: no group contains exactly one side of a rename pair
   (both paths must be in the same group, or neither — a pair may only be
   torn if both sides stay in the input… simplest: if a pair's paths appear
   in the range, both must land in one group).
4. Groups are non-empty arrays of known SHAs.

## Orchestrator `scripts/commit-squash.ts`

```ts
export interface SquashOpts { model: string; thinking?: string; range: Range; branch?: string }
export interface SquashResult { branch: string; commits: Array<{ original: string[]; new: string }> }
export function runSquash(opts: SquashOpts): SquashResult
```

Flow:

1. Preflight: `pi`, `node`, `git` on PATH; `system-prompts/commit-squash.md`
   exists; chdir repo root. (No npx — no lint.)
2. Resolve range → input commits oldest-first; gather per-commit context:
   message + name-status table (renames as pairs, reuse splitter's
   `changeTable` shape) + full `git show <sha>` diff (always, uncapped).
3. Single-commit range → skip pi; plan = `[[sha]]`.
4. Else one pi call (`--print --model … --thinking … -ne
   --append-system-prompt system-prompts/commit-squash.md`); task line:
   `Squash/reorder plan for range <start>..<end>`. Parse plan, validate.
   Failure → repair round with previous output + errors in context file, max
   3, abort exit 1 (reuse `repairLoop`/`stripFences` from `lib/generate.ts`).
5. Rebuild chain oldest→first, `git commit-tree`:
   - Group tree: `read-tree <parentTree>` then `read-tree`/`checkout` the
     **last source commit's tree** for that group? No — a group's tree is the
     tree of its **latest source commit restricted to nothing**: simply use the
     tree of the latest source commit in the group (rebuild = replay of trees).
     Concretely: for output commit built from sources `[s1..sn]` (in input
     order), tree = tree of `sn` merged over parent chain — implement via temp
     index: `read-tree <parent>` + `read-tree <sn>` is wrong for reorders.
     Chosen mechanism: `git read-tree -m`-free approach — build with
     `read-tree <parentTree>` then overlay sn's tree via
     `git read-tree --prefix=/ $snTree`-equivalent using a temp index and
     `git commit-tree -tree $(write-tree)`.
     **Simplification (settled):** each output commit's tree = tree of its
     latest source commit; parent = previous output commit. Because the plan
     covers every input SHA exactly once and the final output commit's latest
     source is the range-end commit, the final tree == END tree by
     construction; intermediate trees are whatever the replay produces.
     Verify with `treeDiffEmpty(rangeEndTree, newHeadTree)` — must be empty.
   - Message: singleton → original message verbatim; group ≥2 → literal `wip`.
   - Identity/dates: author env from earliest source commit, committer env from
     latest source commit (Q6/Q11).
6. Branch `squash/<start7>-<end7>` forced; checkout; print report:
   branch, per input commit `old → new…`, `(N→1)` for squashes, verify hint
   `git diff <END>..squash/… (must be empty)`.
7. Return `{branch, commits}` for in-process wrapper use.

## Wrapper `commit-rebase.ts` change

Insert stage between splitter and writer:

1. `runSplitter` → `{branch: split/…, commits}` (unchanged).
2. `runSquash` on the split output: derive first/last new SHAs, resolve
   `first^..last` (root-aware) as the squash range → `squash/…` branch left in
   place.
3. `runWriter` over the squash output range (same `rangeFromFirstLast`
   pattern) → final ref renamed to `rebase/<start7>-<end7>`, checked out.
4. Summary: `N original → M squash groups → K rewritten`; intermediates
   `split/…` and `squash/…` listed as left in place. Any phase failure → exit 1.

## Prompt (`system-prompts/commit-squash.md`)

- Role: squash/reorder planner. Not a message writer.
- Atomicity guidance: each output commit = one logical change; consecutive
  `wip` commits belonging to the same change should be squashed; never merge
  unrelated changes into one group; order groups by dependency (code → tests →
  docs is a typical good order; a fix that precedes its test belongs after).
- Input includes full diffs — use them; do not guess from messages alone.
- Output: raw JSON only `{"commits": [["sha", …], …]}`. No fences, no
  commentary. Every input SHA exactly once. A rename's two paths must stay in
  one group.
- Repair round: previous output + validation errors in context file.

## Tests

- Unit (`lib/squash.test.ts`): `parsePlan` (valid, fenced, malformed);
  `validatePlan` — missing/duplicate/unknown SHA, empty group, rename-tear
  rejection, valid reorder plan.
- E2E (`lib/e2e.test.ts`, fake pi shim): squash two `wip` commits into one
  (`wip` message, earliest author/latest committer dates); reorder plan applied
  in order; rename-tear → repair → corrected plan; single-commit passthrough
  (no pi call — assert shim not invoked); final `git diff` empty; invalid plan
  3 rounds → exit 1; wrapper 3-stage run produces `rebase/…` with both
  intermediates present; `branch-cleanup.ts` deletes `squash/…`.

## Acceptance checks

1. `commit-squash.ts` on a `split/…` branch of `wip` runs → `squash/…` branch,
   groups squashed, order applied, final diff empty, `wip`/verbatim messages
   per Q5.
2. Dates: squashed commit carries earliest author + latest committer.
3. Rename torn across groups → repair feedback → abort after 3 rounds if never
   fixed.
4. Single-commit range → no pi call, passthrough report.
5. Wrapper: splitter → squash → writer; `rebase/…` final; `split/…` and
   `squash/…` present; summary counts correct.
6. `branch-cleanup.ts` lists/deletes `squash/*`.
7. Docs updated; all test suites pass.

## Out of scope (YAGNI)

Hunk-level splits, per-commit build/test verification, interactive plan
editing, diff truncation/summarization, `-v` flag, lint/gitmoji in squash,
config-driven group heuristics, multi-range plans.