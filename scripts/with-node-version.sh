#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
required="$(tr -d 'v[:space:]' < "$repo_root/.node-version")"

matches_required() {
  local current="$1"
  [[ "$current" == "$required" || "$current" == "$required".* ]]
}

use_homebrew_node() {
  local prefix candidate

  if command -v brew >/dev/null 2>&1; then
    prefix="$(brew --prefix "node@$required" 2>/dev/null || true)"
    candidate="$prefix/bin"
    if [[ -x "$candidate/node" ]]; then
      export PATH="$candidate:$PATH"
      hash -r 2>/dev/null || true
      return 0
    fi
  fi

  for candidate in "/opt/homebrew/opt/node@$required/bin" "/usr/local/opt/node@$required/bin"; do
    if [[ -x "$candidate/node" ]]; then
      export PATH="$candidate:$PATH"
      hash -r 2>/dev/null || true
      return 0
    fi
  done

  return 1
}

current="$(node -p 'process.versions.node' 2>/dev/null || true)"

if ! matches_required "$current"; then
  if command -v fnm >/dev/null 2>&1; then
    eval "$(fnm env --shell bash)"
    fnm use "$required" >/dev/null
  elif [ -s "$HOME/.nvm/nvm.sh" ]; then
    . "$HOME/.nvm/nvm.sh"
    nvm use "$required" >/dev/null
  elif use_homebrew_node; then
    :
  else
    printf "Sketch requires Node %s from .node-version, but current Node is %s and no fnm, nvm, or Homebrew node@%s installation is available.\n" "$required" "${current:-missing}" "$required" >&2
    exit 1
  fi
fi

current="$(node -p 'process.versions.node' 2>/dev/null || true)"

if ! matches_required "$current"; then
  printf "Sketch requires Node %s from .node-version, but current Node is %s.\n" "$required" "${current:-missing}" >&2
  exit 1
fi

exec "$@"
