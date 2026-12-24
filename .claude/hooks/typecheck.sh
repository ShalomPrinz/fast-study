#!/usr/bin/env bash
# Stop/SubagentStop hook: typechecks frontend/ and mobile/ when their sources changed — the one
# check no linter here does. Blocks the turn on failure. See docs/END-OF-TURN.md.
set -uo pipefail

payload="$(cat)"
# The tree the session is working in, not the one it started in — see docs/DESIGN.md.
cwd="$(printf '%s' "$payload" | jq -r '.cwd // empty' 2>/dev/null)"
ROOT="$(git -C "${cwd:-.}" rev-parse --show-toplevel 2>/dev/null)"
[ -d "$ROOT" ] || ROOT="${CLAUDE_PROJECT_DIR:-}"
[ -d "$ROOT" ] || ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -d "$ROOT" ] || exit 0
cd "$ROOT" || exit 0

session="$(printf '%s' "$payload" | jq -r '.session_id // "nosession"' 2>/dev/null || echo nosession)"
state="${TMPDIR:-/tmp}/claude-typecheck-${session}"

# NUL-delimited so Hebrew and spaced filenames survive.
mapfile -d '' -t changed < <(
  git diff --name-only -z HEAD 2>/dev/null
  git ls-files --others --exclude-standard -z 2>/dev/null
)
# systemMessage is the only channel that reaches the user — always report, even when idle.
report() { jq -n --arg m "$1" '{systemMessage: $m, suppressOutput: true}'; }

[ ${#changed[@]} -eq 0 ] && { report "typecheck -"; exit 0; }

# Each TS package tsc checks: frontend/, and mobile/, which reads frontend/src/types.ts and the generated/ files it re-exports.
check=()
for f in "${changed[@]}"; do
  [ -f "$f" ] || continue
  case "$f" in
    frontend/src/types.ts|frontend/src/generated/*.ts) check+=(frontend mobile) ;;
    frontend/*.ts|frontend/*.tsx) check+=(frontend) ;;
    mobile/*.ts|mobile/*.tsx) check+=(mobile) ;;
  esac
done
mapfile -t check < <(printf '%s\n' "${check[@]}" | sort -u | while read -r p; do [ -d "$p" ] && echo "$p"; done)
[ ${#check[@]} -eq 0 ] && { report "typecheck -"; exit 0; }

# Shared by every session and subagent on this tree, keyed by its path — see docs/END-OF-TURN.md.
cache="${TMPDIR:-/tmp}/claude-typecheck-tree-$(printf '%s' "$ROOT" | md5sum | cut -c1-12)"
mkdir -p "$cache"

# Everything a package's tsc reads that git can see; frontend links @faststudy/sentry from lib/.
sources() {   # $1 = package
  case "$1" in
    frontend) echo frontend lib ;;
    mobile) echo mobile frontend/src/types.ts frontend/src/generated ;;
  esac
}
inputs() {   # $1 = package
  local paths
  read -r -a paths <<< "$(sources "$1")"
  {
    git rev-parse HEAD
    git diff --binary HEAD -- "${paths[@]}"
    git ls-files --others --exclude-standard -z -- "${paths[@]}" |
      while IFS= read -r -d '' f; do [ -f "$f" ] && printf '%s\0' "$f" && cat "$f"; done
    cat "$1/node_modules/.package-lock.json" 2>/dev/null
  } | md5sum | cut -d' ' -f1
}
passed() { [ "$(cat "$cache/ok-$1" 2>/dev/null)" = "$2" ]; }

# A package with no install has no tsc inputs to trust (only cloud sessions install mobile/), so it is skipped.
declare -A before=()
todo=() skipped=()
for pkg in "${check[@]}"; do
  [ -d "$pkg/node_modules" ] || { skipped+=("$pkg"); continue; }
  before[$pkg]="$(inputs "$pkg")"
  passed "$pkg" "${before[$pkg]}" || todo+=("$pkg")
done
note=""
[ ${#skipped[@]} -gt 0 ] && note=" (skipped ${skipped[*]}: no node_modules)"
[ ${#before[@]} -eq 0 ] && { rm -f "$state"; report "typecheck -$note"; exit 0; }
[ ${#todo[@]} -eq 0 ] && { rm -f "$state"; report "typecheck ✓ (unchanged)$note"; exit 0; }

# One tsc per tree at a time, so parallel agents never write the build info together.
exec 9>"$cache/lock"
locked=0
flock -w 60 9 && locked=1

failures=""
for pkg in "${todo[@]}"; do
  # A parallel run may have passed these exact inputs while this one waited.
  passed "$pkg" "${before[$pkg]}" && continue
  incr=()
  [ "$locked" = 1 ] && incr=(--incremental --tsBuildInfoFile "$cache/tsbuildinfo-$pkg")
  # Same typecheck `npm run build` does, without the vite bundle. Whole-project: tsc
  # has no meaningful per-file mode; --incremental rechecks only what a change reaches.
  if out="$(cd "$pkg" && npx tsc --noEmit "${incr[@]}" 2>&1)"; then
    # Stamp only if nothing moved mid-run, else tsc may have checked a mix of two states.
    if [ "$(inputs "$pkg")" = "${before[$pkg]}" ]; then
      printf '%s' "${before[$pkg]}" > "$cache/ok-$pkg.$$" && mv -f "$cache/ok-$pkg.$$" "$cache/ok-$pkg"
    fi
  else
    failures+="[$pkg] tsc --noEmit failed:"$'\n'"$(printf '%s\n' "$out" | head -30)"$'\n'
  fi
done

if [ -z "$failures" ]; then
  rm -f "$state"
  report "typecheck ✓$note"
  exit 0
fi

# An identical failure twice downgrades to a warning instead of looping — see docs/DESIGN.md.
sig="$(printf '%s' "$failures" | md5sum | cut -d' ' -f1)"
if [ "$(cat "$state" 2>/dev/null)" = "$sig" ]; then
  rm -f "$state"
  jq -n --arg m "typecheck.sh still failing (unchanged) — not blocking again:"$'\n'"$failures" \
    '{systemMessage: $m, suppressOutput: false}'
  exit 0
fi

printf '%s' "$sig" > "$state"
printf 'typecheck.sh found problems in the code you just changed. Fix them, then finish.\n\n%s' "$failures" >&2
exit 2
