#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"

branch="$(git -C "$repo_root" branch --show-current)"
if [[ -z "$branch" ]]; then
  branch="detached-$(git -C "$repo_root" rev-parse --short HEAD)"
fi

safe_branch="${branch//[^A-Za-z0-9_.-]/_}"
export SQLITE_PATH="$repo_root/data/branch-dbs/${safe_branch}.db"
main_db="$repo_root/data/sketch.db"

mkdir -p "$(dirname "$SQLITE_PATH")"

if [[ ! -e "$SQLITE_PATH" && -e "$main_db" ]]; then
  if ! command -v sqlite3 >/dev/null 2>&1; then
    printf 'Cannot seed a WAL-mode branch database safely: sqlite3 is required.\n' >&2
    exit 1
  fi
  sqlite3 "$main_db" ".backup '$SQLITE_PATH'"
  printf 'Seeded branch database from: %s\n' "$main_db"
fi

if command -v sqlite3 >/dev/null 2>&1 && [[ -e "$SQLITE_PATH" ]]; then
  integrity="$(sqlite3 "$SQLITE_PATH" 'PRAGMA integrity_check;')"
  if [[ "$integrity" != "ok" ]]; then
    printf 'Branch database failed integrity check: %s\n' "$SQLITE_PATH" >&2
    printf '%s\n' "$integrity" >&2
    exit 1
  fi
fi

printf 'Using branch database: %s\n' "$SQLITE_PATH"

cd "$repo_root"
exec bash "$script_dir/with-node-version.sh" corepack pnpm dev
