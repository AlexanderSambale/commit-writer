---
name: commit-rewrite
description: Rewrite one commit's message to conventional-commit + gitmoji format.
---

Rewrite the commit message for commit `$1` and emphasize on why.

## Steps

1. Run `git show $1` with the bash tool to inspect the change.
2. Compose exactly ONE commit message for it.

## Format

One header line, then optionally a blank line and a body:

    type(scope)!: :gitmoji: subject

## Rules

- `type`: one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- `scope`: optional, one lowercase word (letters, digits, hyphens), in parentheses.
- `!` directly before the colon only for breaking changes. If `!` is present, the message
  MUST end with a footer block: a blank line, then `BREAKING CHANGE: <what breaks and how>`.
  commitlint rejects `!` without that footer.
- gitmoji: exactly one, written as `:code:`, immediately before the subject, one space after the colon.
  Canonical allowlist: `gitmoji-check.ts` in the repo root (read it if unsure).
- subject: English, imperative mood ("add", not "added"/"adds"/"adding"), at most 72 chars, no trailing period.
- body: only when the why is non-obvious, breaking, or needs migration notes; wrap lines at 72 chars; bullets use `-`.
- Never: "this commit", first/second person, AI attribution, restating file names the scope already covers.

## Output

Print ONLY the raw message. No code fences, no commentary, no quotes, no trailing whitespace.

## Repair round

Arguments after the commit hash: `${2:-none}`

If that value is `none`, ignore this section. Otherwise it is a file path: a
previous attempt failed lint. Read the file with the read tool — it contains
the previous candidate and the exact lint errors. Keep the same intent, fix
every listed error, and emit the full corrected message.