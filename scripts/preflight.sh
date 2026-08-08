#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
strict=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --strict)
      strict=1
      ;;
    *)
      printf 'Unknown option: %s\n' "$1" >&2
      exit 2
      ;;
  esac
  shift
done

required_node="$(tr -d 'v[:space:]' < "$repo_root/.node-version")"
required_major="${required_node%%.*}"
current_node="$(node -p 'process.versions.node' 2>/dev/null || true)"
node_status="ok"
version_at_least_required() {
  local current="$1"
  local current_major current_minor current_patch required_minor required_patch

  IFS=. read -r current_major current_minor current_patch <<< "${current%%-*}"
  IFS=. read -r _ required_minor required_patch <<< "$required_node"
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

if ! version_at_least_required "$current_node"; then
  node_status="mismatch"
fi

package_manager="$(node -p 'JSON.parse(require("fs").readFileSync("package.json", "utf8")).packageManager || ""' 2>/dev/null || true)"
expected_pnpm="${package_manager#pnpm@}"
actual_pnpm=""
if command -v corepack >/dev/null 2>&1; then
  actual_pnpm="$(corepack pnpm --version 2>/dev/null || true)"
fi
pnpm_status="ok"
if [[ -z "$expected_pnpm" || -z "$actual_pnpm" || "$expected_pnpm" != "$actual_pnpm" ]]; then
  pnpm_status="mismatch"
fi

git_root="$(git -C "$repo_root" rev-parse --show-toplevel 2>/dev/null || true)"
if [[ "$git_root" != "$repo_root" ]]; then
  printf 'preflight: %s is not a Git worktree root\n' "$repo_root" >&2
  exit 1
fi

branch="$(git -C "$repo_root" branch --show-current 2>/dev/null || true)"
if [[ -z "$branch" ]]; then
  branch="detached-$(git -C "$repo_root" rev-parse --short HEAD)"
fi

dirty_files="$(git -C "$repo_root" status --porcelain=v1 --untracked-files=all | wc -l | tr -d ' ')"
planning_line="$(git -C "$repo_root" submodule status -- .planning 2>/dev/null || true)"
planning_status="not-configured"
if [[ -n "$planning_line" ]]; then
  case "${planning_line:0:1}" in
    -) planning_status="uninitialized" ;;
    +) planning_status="checked-out-at-different-commit" ;;
    U) planning_status="conflicted" ;;
    *) planning_status="initialized" ;;
  esac
fi

env_status="missing"
[[ -f "$repo_root/.env" ]] && env_status="present"
data_status="missing"
[[ -d "$repo_root/data" ]] && data_status="present"

native_status="not-installed"
if [[ -d "$repo_root/packages/server/node_modules/better-sqlite3" ]]; then
  if (cd "$repo_root/packages/server" && node -e "require('better-sqlite3')") >/dev/null 2>&1; then
    native_status="ok"
  else
    native_status="mismatch"
  fi
fi

printf 'repo=%s\n' "$repo_root"
printf 'branch=%s\n' "$branch"
printf 'dirty_files=%s\n' "$dirty_files"
printf 'node=%s required=%s status=%s\n' "${current_node:-missing}" "$required_node" "$node_status"
printf 'pnpm=%s required=%s status=%s\n' "${actual_pnpm:-missing}" "${expected_pnpm:-missing}" "$pnpm_status"
printf 'planning=%s\n' "$planning_status"
printf 'env=%s data=%s\n' "$env_status" "$data_status"
printf 'better-sqlite3=%s\n' "$native_status"

failures=()
[[ "$node_status" == "ok" ]] || failures+=("Node runtime mismatch")
[[ "$pnpm_status" == "ok" ]] || failures+=("pnpm package-manager mismatch")
[[ "$native_status" != "mismatch" ]] || failures+=("better-sqlite3 native module does not load under this Node runtime")
[[ "$planning_status" != "conflicted" ]] || failures+=(".planning submodule is conflicted")

if [[ "$strict" == "1" && ${#failures[@]} -gt 0 ]]; then
  printf 'preflight: failed\n' >&2
  for failure in "${failures[@]}"; do
    printf '  - %s\n' "$failure" >&2
  done
  exit 1
fi

if [[ ${#failures[@]} -gt 0 ]]; then
  printf 'preflight: warnings\n' >&2
  for failure in "${failures[@]}"; do
    printf '  - %s\n' "$failure" >&2
  done
else
  printf 'preflight: ok\n'
fi
