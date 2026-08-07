#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
required="$(tr -d '[:space:]' < "$repo_root/.node-version")"
current="$(node -p 'process.versions.node' 2>/dev/null || true)"

if [[ "$current" != "$required" && "$current" != "$required".* ]]; then
  printf 'Sketch requires Node %s, but this install is running under %s.\n' "$required" "${current:-missing}" >&2
  printf 'Run: bash scripts/install.sh --frozen-lockfile\n' >&2
  exit 1
fi
