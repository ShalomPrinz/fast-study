#!/usr/bin/env bash
# Stop/SubagentStop hook: lints changed files — ruff for backend/ + database/ + lib/,
# eslint for frontend/ + mobile/ + downloader/ + lib/ + site/. Blocks the turn on failure. See docs/END-OF-TURN.md.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

payload="$(cat)"
# The tree the session is working in, not the one it started in — see docs/DESIGN.md.
cwd="$(printf '%s' "$payload" | jq -r '.cwd // empty' 2>/dev/null)"
ROOT="$(git -C "${cwd:-.}" rev-parse --show-toplevel 2>/dev/null)"
[ -d "$ROOT" ] || ROOT="${CLAUDE_PROJECT_DIR:-}"
[ -d "$ROOT" ] || ROOT="$(git rev-parse --show-toplevel 2>/dev/null)"
[ -d "$ROOT" ] || exit 0
cd "$ROOT" || exit 0

session="$(printf '%s' "$payload" | jq -r '.session_id // "nosession"' 2>/dev/null || echo nosession)"
state="${TMPDIR:-/tmp}/claude-lint-${session}"

mapfile -d '' -t changed < <(
  git diff --name-only -z HEAD 2>/dev/null
  git ls-files --others --exclude-standard -z 2>/dev/null
)
# systemMessage is the only channel that reaches the user — always report, even when idle.
report() { jq -n --arg m "$1" '{systemMessage: $m, suppressOutput: true}'; }

[ ${#changed[@]} -eq 0 ] && { report "lint -"; exit 0; }

py=() jsts=()
for f in "${changed[@]}"; do
  [ -f "$f" ] || continue
  case "$f" in
    backend/*.py|database/*.py|lib/*.py)                          py+=("$f") ;;
    frontend/*.ts|frontend/*.tsx|mobile/*.ts|mobile/*.tsx|downloader/*.js|lib/*.js|site/*.js|site/*.mjs) jsts+=("$f") ;;
  esac
done

failures=""

# ruff config lives in the root ruff.toml (pyflakes-level only, no style).
if [ ${#py[@]} -gt 0 ]; then
  if ! out="$(uvx ruff@0.17.3 check --quiet --output-format concise "${py[@]}" 2>&1)"; then
    failures+="[ruff]"$'\n'"$(printf '%s\n' "$out" | head -30)"$'\n\n'
  fi
fi

# One eslint install at the repo root covers every JS/TS surface — see eslint.config.js.
if [ ${#jsts[@]} -gt 0 ]; then
  if ! out="$(npx eslint "${jsts[@]}" 2>&1)"; then
    failures+="[eslint]"$'\n'"$(printf '%s\n' "$out" | head -30)"$'\n\n'
  fi
fi

# Enforcement only; the CSS layout rule lives in frontend/docs/ARCHITECTURE.md.
main_tsx="frontend/src/main.tsx"
css_bad=""
if [ -f "$main_tsx" ]; then
  stray="$(grep -nE "^import .*\.css'" "$main_tsx" | grep -v "styles/tokens.css" || true)"
  [ -n "$stray" ] && css_bad+="main.tsx imports a stylesheet other than styles/tokens.css:"$'\n'"$stray"$'\n'
fi
if [ -f frontend/src/styles/tokens.css ]; then
  cls="$(grep -nE '^\s*\.[a-zA-Z]' frontend/src/styles/tokens.css || true)"
  [ -n "$cls" ] && css_bad+="tokens.css holds the reset and :root only — no class selectors:"$'\n'"$cls"$'\n'
fi
[ -f frontend/src/index.css ] && css_bad+="frontend/src/index.css is back; component CSS belongs beside its component."$'\n'
css_changed=0
for f in "${changed[@]}"; do case "$f" in frontend/*.css) css_changed=1 ;; esac; done
if [ "$css_changed" = 1 ] && [ -d frontend/src ]; then
  if ! ties="$(python3 "$here/shared/css_ties.py" frontend/src 2>&1)"; then
    css_bad+="shared/css_ties.py crashed:"$'\n'"$(printf '%s\n' "$ties" | tail -5)"$'\n'
  else
    ties="$(printf '%s\n' "$ties" | head -20)"
    [ -n "$ties" ] && css_bad+="the same selector sets the same property in two stylesheets, so source order decides — qualify one (more specific) or merge them:"$'\n'"$ties"$'\n'
  fi
fi
# A module path that differs from a sibling's only in case resolves to either on Windows and macOS.
if [ -d frontend/src ]; then
  clash="$(find frontend/src -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.css' \) \
    | sed -E 's/\.test\.tsx?$//; s/\.tsx?$//' | sort -u | awk '{ k = tolower($0); if (k in seen) print seen[k] " / " $0; else seen[k] = $0 }')"
  [ -n "$clash" ] && css_bad+="module paths that differ only in case (break the build on Windows and macOS) — rename one:"$'\n'"$clash"$'\n'
fi
if [ -n "$css_bad" ]; then
  failures+="[css]"$'\n'"$css_bad"$'\n'
fi

if [ -z "$failures" ]; then
  rm -f "$state"
  if [ $((${#py[@]} + ${#jsts[@]})) -eq 0 ]; then
    report "lint -"
  else
    report "lint ✓"
  fi
  exit 0
fi

# An identical failure twice downgrades to a warning instead of looping — see docs/DESIGN.md.
sig="$(printf '%s' "$failures" | md5sum | cut -d' ' -f1)"
if [ "$(cat "$state" 2>/dev/null)" = "$sig" ]; then
  rm -f "$state"
  jq -n --arg m "lint.sh still failing (unchanged) — not blocking again:"$'\n'"$failures" \
    '{systemMessage: $m, suppressOutput: false}'
  exit 0
fi

printf '%s' "$sig" > "$state"
printf 'lint.sh found problems in the code you just changed. Fix them, then finish.\n\n%s' "$failures" >&2
exit 2
