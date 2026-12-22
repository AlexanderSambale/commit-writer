#!/usr/bin/env bash
# Rewrite commit messages in a range to `type(scope)?: :gitmoji: subject`
# (conventional commits + gitmoji) via a noninteractive pi agent.
#
# History is rebuilt with `git commit-tree` plumbing on a new branch
# `rewrite/<start7>-<end7>`. The original branch and working tree are never
# touched.
#
# Usage: commit-writer.sh --model <pattern> [--thinking <level>] <START> [END]
set -euo pipefail

die() { printf 'commit-writer: %s\n' "$*" >&2; exit 1; }

usage() {
  printf 'usage: commit-writer.sh --model <pattern> [--thinking <level>] <START> [END]\n' >&2
  exit 2
}

MODEL=""
THINKING=""
START=""
END=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --model) MODEL="${2:?--model needs a value}"; shift 2 ;;
    --thinking) THINKING="${2:?--thinking needs a value}"; shift 2 ;;
    -h | --help) usage ;;
    --*) usage ;;
    *)
      if [[ -z "$START" ]]; then START="$1"
      elif [[ -z "$END" ]]; then END="$1"
      else usage
      fi
      shift ;;
  esac
done
[[ -n "$MODEL" ]] || die "--model is required"
[[ -n "$START" ]] || usage
END="${END:-HEAD}"

command -v pi >/dev/null || die "pi not found on PATH"
command -v node >/dev/null || die "node not found on PATH"
git rev-parse --git-dir >/dev/null 2>&1 || die "not inside a git repository"
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

TEMPLATE=".pi/agent/prompts/commit-rewrite.md"
[[ -f "$TEMPLATE" ]] || die "prompt template missing: $TEMPLATE"
[[ -f commitlint.config.mjs ]] || die "commitlint.config.mjs missing"
[[ -f gitmoji-check.mjs ]] || die "gitmoji-check.mjs missing"

# Preflight lint tools; npx fetches @commitlint/cli once, then it is cached.
npx -y @commitlint/cli@21 --version >/dev/null 2>&1 || die "@commitlint/cli unavailable via npx"

git merge-base --is-ancestor "$START" "$END" || die "START is not an ancestor of END"
START_SHA="$(git rev-parse "$START")"
END_SHA="$(git rev-parse "$END")"

# Enumerate range, oldest first. START at root commit: whole history up to END.
ROOT_COMMIT=1
if git rev-parse -q --verify "$START_SHA^" >/dev/null 2>&1; then
  ROOT_COMMIT=0
fi
if (( ROOT_COMMIT )); then
  mapfile -t COMMITS < <(git rev-list --reverse "$END_SHA")
else
  mapfile -t COMMITS < <(git rev-list --reverse "$START_SHA^..$END_SHA")
fi
(( ${#COMMITS[@]} > 0 )) || die "range is empty"

for c in "${COMMITS[@]}"; do
  # rev-list --parents -n 1: <commit> <parent...> — more than 2 words = merge.
  if (( $(git rev-list --parents -n 1 "$c" | wc -w) > 2 )); then
    die "linear history required: merge commit $c in range"
  fi
done

CONTEXT_FILE="$(mktemp)"
trap 'rm -f "$CONTEXT_FILE"' EXIT

# lint_check <message>: prints combined lint errors, returns 1 when invalid.
lint_check() {
  local msg="$1" out rc=0 errs=""
  out="$(printf '%s\n' "$msg" | npx -y @commitlint/cli@21 --config commitlint.config.mjs 2>&1)" || {
    rc=1
    errs+="commitlint: $out"$'\n'
  }
  out="$(node gitmoji-check.mjs "${msg%%$'\n'*}" 2>&1)" || {
    rc=1
    errs+="$out"$'\n'
  }
  if (( rc )); then printf '%s' "$errs"; return 1; fi
}

# strip_fences <text>: drop surrounding ``` fence lines if the model added them.
strip_fences() {
  local text="$1"
  if [[ "$text" == '```'* ]]; then
    text="${text#'```'}"
    text="${text#*$'\n'}"
  fi
  if [[ "$text" == *$'\n```' ]]; then
    text="${text%'```'}"
  fi
  printf '%s' "$text"
}

# generate <hash>: pi round 1 (no repair context).
generate() {
  local hash="$1"
  pi --print --model "$MODEL" ${THINKING:+--thinking "$THINKING"} \
    --tools read,bash -ne \
    --prompt-template "$TEMPLATE" \
    "/commit-rewrite $hash none"
}

# regenerate <hash>: pi round N with lint errors in CONTEXT_FILE.
regenerate() {
  local hash="$1"
  pi --print --model "$MODEL" ${THINKING:+--thinking "$THINKING"} \
    --tools read,bash -ne \
    --prompt-template "$TEMPLATE" \
    "/commit-rewrite $hash $CONTEXT_FILE"
}

MAX_ROUNDS=3
MESSAGES=()
for c in "${COMMITS[@]}"; do
  msg=""
  errors=""
  for ((round = 1; round <= MAX_ROUNDS; round++)); do
    if (( round == 1 )); then
      out="$(generate "$c")"
    else
      printf 'Previous candidate:\n%s\n\nLint errors:\n%s\n' "$msg" "$errors" >"$CONTEXT_FILE"
      out="$(regenerate "$c")"
    fi
    msg="$(strip_fences "$out")"
    [[ -n "$msg" ]] || die "empty generation for commit $c (round $round)"
    if errors="$(lint_check "$msg")"; then
      MESSAGES+=("$msg")
      break
    fi
    if (( round == MAX_ROUNDS )); then
      die "commit $c failed lint after $MAX_ROUNDS rounds:
$errors"
    fi
    printf 'commit-writer: %s failed lint (round %d/%d), retrying\n' "$c" "$round" "$MAX_ROUNDS" >&2
  done
done

# Build chain oldest -> first with plumbing; identity + dates preserved.
parent=""
(( ROOT_COMMIT )) || parent="$(git rev-parse "$START_SHA^")"
PAIRS=()
for i in "${!COMMITS[@]}"; do
  c="${COMMITS[$i]}"
  tree="$(git rev-parse "$c^{tree}")"
  IFS=$'\x1f' read -r an ae ad cn ce cd_ < <(
    git log -1 --format='%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd' --date=raw "$c"
  )
  new="$(
    GIT_AUTHOR_NAME="$an" GIT_AUTHOR_EMAIL="$ae" GIT_AUTHOR_DATE="$ad" \
      GIT_COMMITTER_NAME="$cn" GIT_COMMITTER_EMAIL="$ce" GIT_COMMITTER_DATE="$cd_" \
      git commit-tree "$tree" ${parent:+-p "$parent"} <<<"${MESSAGES[$i]}"
  )"
  PAIRS+=("$c $new")
  parent="$new"
done

BRANCH="rewrite/${START_SHA:0:7}-${END_SHA:0:7}"
git branch -f "$BRANCH" "$parent"

git diff --quiet "$END_SHA" "$BRANCH" || die "internal error: $BRANCH tree differs from $END_SHA"

printf 'branch: %s\n' "$BRANCH"
for pair in "${PAIRS[@]}"; do printf '  %s\n' "$pair"; done
printf 'verify: git diff %s..%s (must be empty)\n' "$END_SHA" "$BRANCH"
printf 'review: git log --oneline %s..%s\n' "$END_SHA" "$BRANCH"