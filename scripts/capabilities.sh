#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
cd "$repo_root"

version_of() {
  local command_name="$1"
  local version
  if ! command -v "$command_name" >/dev/null 2>&1; then
    printf 'missing\n'
    return
  fi
  version="$($command_name --version 2>/dev/null | sed -n '1p' || true)"
  printf '%s\n' "${version:-available}"
}

local_version_of() {
  local command_name="$1"
  local package_filter="${2:-}"
  local version
  if [[ -n "$package_filter" ]]; then
    version="$(corepack pnpm --filter "$package_filter" exec "$command_name" --version 2>/dev/null | sed -n '1p' || true)"
  else
    version="$(corepack pnpm exec "$command_name" --version 2>/dev/null | sed -n '1p' || true)"
  fi
  printf '%s\n' "${version:-missing}"
}

printf 'repo=%s\n' "$repo_root"
printf 'node.path=%s\n' "$(command -v node || printf 'missing')"
printf 'node.version=%s\n' "$(version_of node)"
printf 'packageManager=%s\n' "$(node -p 'JSON.parse(require("fs").readFileSync("package.json", "utf8")).packageManager || "missing"')"
printf 'corepack.version=%s\n' "$(version_of corepack)"
printf 'pnpm.version=%s\n' "$(corepack pnpm --version 2>/dev/null || printf 'missing')"
printf 'git.version=%s\n' "$(version_of git)"
printf 'python3.version=%s\n' "$(version_of python3)"
printf 'sqlite3.version=%s\n' "$(version_of sqlite3)"
printf 'gh.version=%s\n' "$(version_of gh)"
printf 'biome.version=%s\n' "$(local_version_of biome)"
printf 'tsx.version=%s\n' "$(local_version_of tsx)"
printf 'vitest.version=%s\n' "$(local_version_of vitest @sketch/server)"
printf 'planning.status=%s\n' "$(git submodule status -- .planning 2>/dev/null || printf 'not-configured')"
