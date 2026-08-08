#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
required="$(tr -d '[:space:]' < "$repo_root/.node-version")"
required_major="${required%%.*}"
current="$(node -p 'process.versions.node' 2>/dev/null || true)"

version_at_least_required() {
  local current_version="$1"
  local current_major current_minor current_patch required_minor required_patch

  IFS=. read -r current_major current_minor current_patch <<< "${current_version%%-*}"
  IFS=. read -r _ required_minor required_patch <<< "$required"
  current_patch="${current_patch:-0}"
  required_patch="${required_patch:-0}"

  [[ "$current_major" =~ ^[0-9]+$ ]] || return 1
  [[ "$current_minor" =~ ^[0-9]+$ ]] || return 1
  [[ "$current_patch" =~ ^[0-9]+$ ]] || return 1
  [[ "$required_major" =~ ^[0-9]+$ ]] || return 1
  [[ "$required_minor" =~ ^[0-9]+$ ]] || return 1
  [[ "$required_patch" =~ ^[0-9]+$ ]] || return 1

  ((
    10#$current_major == 10#$required_major &&
    (10#$current_minor > 10#$required_minor ||
      (10#$current_minor == 10#$required_minor && 10#$current_patch >= 10#$required_patch))
  ))
}

if ! version_at_least_required "$current"; then
  printf 'Sketch requires Node %s or newer within major version %s, but this install is running under %s.\n' "$required" "$required_major" "${current:-missing}" >&2
  printf 'Run: bash scripts/install.sh --frozen-lockfile\n' >&2
  exit 1
fi
