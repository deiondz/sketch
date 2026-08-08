#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
required="$(tr -d 'v[:space:]' < "$repo_root/.node-version")"
required_major="${required%%.*}"

version_at_least_required() {
  local current="$1"
  local current_major current_minor current_patch required_minor required_patch

  IFS=. read -r current_major current_minor current_patch <<< "${current%%-*}"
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

matches_required() {
  version_at_least_required "$1"
}

use_fnm_node() {
  local current fnm_env
  command -v fnm >/dev/null 2>&1 || return 1
  fnm_env="$(fnm env --shell bash 2>/dev/null)" || return 1
  eval "$fnm_env" || return 1
  fnm use "$required" >/dev/null 2>&1 || fnm use "$required_major" >/dev/null 2>&1 || return 1
  current="$(node -p 'process.versions.node' 2>/dev/null || true)"
  matches_required "$current"
}

use_nvm_node() {
  local current
  [[ -s "$HOME/.nvm/nvm.sh" ]] || return 1
  . "$HOME/.nvm/nvm.sh" || return 1
  nvm use "$required" >/dev/null 2>&1 || nvm use "$required_major" >/dev/null 2>&1 || return 1
  current="$(node -p 'process.versions.node' 2>/dev/null || true)"
  matches_required "$current"
}

use_homebrew_node() {
  local prefix candidate

  if command -v brew >/dev/null 2>&1; then
    prefix="$(brew --prefix "node@$required_major" 2>/dev/null || true)"
    if [[ -n "$prefix" && -x "$prefix/bin/node" ]]; then
      candidate="$prefix/bin"
      export PATH="$candidate:$PATH"
      hash -r 2>/dev/null || true
      matches_required "$(node -p 'process.versions.node' 2>/dev/null || true)"
      return $?
    fi
  fi

  for candidate in "/opt/homebrew/opt/node@$required_major/bin" "/usr/local/opt/node@$required_major/bin"; do
    if [[ -x "$candidate/node" ]]; then
      export PATH="$candidate:$PATH"
      hash -r 2>/dev/null || true
      matches_required "$(node -p 'process.versions.node' 2>/dev/null || true)"
      return $?
    fi
  done

  return 1
}

current="$(node -p 'process.versions.node' 2>/dev/null || true)"

if ! matches_required "$current"; then
  if use_fnm_node; then
    :
  elif use_nvm_node; then
    :
  elif use_homebrew_node; then
    :
  else
    printf "Sketch requires Node %s or newer within major version %s, but current Node is %s and no usable fnm, nvm, or Homebrew node@%s installation is available.\n" "$required" "$required_major" "${current:-missing}" "$required_major" >&2
    exit 1
  fi
fi

current="$(node -p 'process.versions.node' 2>/dev/null || true)"

if ! matches_required "$current"; then
  printf "Sketch requires Node %s or newer within major version %s, but current Node is %s.\n" "$required" "$required_major" "${current:-missing}" >&2
  exit 1
fi

exec "$@"
