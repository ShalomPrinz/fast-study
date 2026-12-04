#!/usr/bin/env bash
# Runs one hook script beside this file, picked by its extension; a missing one is a no-op, so a branch
# that predates a hook still runs the rest. Every settings.json entry calls this — see docs/DESIGN.md.
dir="$(dirname "${BASH_SOURCE[0]}")"
case "$1" in
  *.py) [ -f "$dir/$1" ] && exec python3 "$dir/$1" ;;
  *.sh) [ -f "$dir/$1" ] && exec bash "$dir/$1" ;;
esac
exit 0
