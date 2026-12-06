#!/usr/bin/env bash
# Cloud environment setup script: paste into the environment's "Setup script" at claude.ai/code. It
# runs as root before Claude Code starts and is snapshot-cached, so it provisions only the VM — see docs/CLOUD.md.
set -uo pipefail

# Keep in step with .github/actions/harness-setup/action.yml, which pins the shipped tectonic.
TECTONIC_VERSION=0.17.0

if ! command -v tectonic >/dev/null 2>&1; then
  curl -fsSL "https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${TECTONIC_VERSION}/tectonic-${TECTONIC_VERSION}-x86_64-unknown-linux-musl.tar.gz" \
    | tar -xz -C /usr/local/bin tectonic || echo "cloud setup: tectonic download failed" >&2
fi

# Keep in step with .github/actions/harness-setup/action.yml; the image's Debian pandoc is too old for
# backend/assets/templates/pandoc_template.tex, so every PDF step fails without this.
PANDOC_VERSION=3.13

if ! pandoc --version 2>/dev/null | head -1 | grep -qx "pandoc ${PANDOC_VERSION}"; then
  deb="$(mktemp --suffix=.deb)"
  { curl -fsSL --retry 3 -o "$deb" "https://github.com/jgm/pandoc/releases/download/${PANDOC_VERSION}/pandoc-${PANDOC_VERSION}-1-amd64.deb" \
    && dpkg -i "$deb" >/dev/null; } || echo "cloud setup: pandoc install failed" >&2
  rm -f "$deb"
fi

# Fetches the LaTeX bundle index into the snapshot; needs the fullyjustified.net hosts allowlisted.
# A failure only leaves PDF rendering to fetch on first use, so it never fails the session start.
if command -v tectonic >/dev/null 2>&1; then
  warm="$(mktemp -d)"
  printf '\\documentclass{article}\\begin{document}warm\\end{document}\n' > "$warm/warm.tex"
  (cd "$warm" && timeout 240 tectonic warm.tex >/dev/null 2>&1) || echo "cloud setup: tectonic bundle fetch failed" >&2
  rm -rf "$warm"
fi

exit 0
