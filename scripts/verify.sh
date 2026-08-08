#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
mode="${1:-changed}"

case "$mode" in
  changed|full) ;;
  *)
    printf 'Usage: %s [changed|full]\n' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac

cd "$repo_root"

run_pnpm() {
  bash "$repo_root/scripts/with-node-version.sh" corepack pnpm "$@"
}

if [[ "$mode" == "full" ]]; then
  printf 'verify: running full lint, typecheck, test, and build gates\n'
  run_pnpm lint
  run_pnpm typecheck
  run_pnpm test
  run_pnpm build
  printf 'verify: full gates passed\n'
  exit 0
fi

changed_files=()
while IFS= read -r path; do
  [[ -n "$path" ]] && changed_files+=("$path")
done < <(
  {
    git diff --name-only --diff-filter=ACMRD
    git diff --cached --name-only --diff-filter=ACMRD
    git ls-files --others --exclude-standard
  } | sort -u
)

if [[ ${#changed_files[@]} -eq 0 ]]; then
  printf 'verify: no changed files; nothing to verify\n'
  exit 0
fi

lint_targets=()
code_changed=0
test_or_source_changed=0

ignored_path() {
  case "$1" in
    .pi-subagents/*|.scratch/*|*.DS_Store|docs/*.html|docs/*.md|.planning)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

for path in "${changed_files[@]}"; do
  if ignored_path "$path"; then
    continue
  fi

  case "$path" in
    *.ts|*.tsx|*.js|*.jsx|*.json|*.css)
      if [[ -f "$path" ]]; then
        lint_targets+=("$path")
      fi
      ;;
  esac

  case "$path" in
    packages/*/src/*|packages/*/package.json|package.json|pnpm-lock.yaml|pnpm-workspace.yaml|tsconfig*.json|packages/*/tsconfig*.json|packages/*/*.config.*|*.config.*|scripts/*|.node-version|.npmrc|.husky/*|.github/workflows/*)
      code_changed=1
      ;;
  esac

  case "$path" in
    packages/*/src/*|packages/*/package.json|package.json|pnpm-lock.yaml|pnpm-workspace.yaml|tsconfig*.json|packages/*/tsconfig*.json|packages/*/*.config.*|*.config.*|scripts/*|.node-version|.npmrc|.husky/*)
      test_or_source_changed=1
      ;;
  esac
done

printf 'verify: changed files=%s code=%s\n' "${#changed_files[@]}" "$code_changed"

if [[ ${#lint_targets[@]} -gt 0 ]]; then
  printf 'verify: lint targets=%s\n' "${#lint_targets[@]}"
  run_pnpm exec biome check --no-errors-on-unmatched "${lint_targets[@]}"
else
  printf 'verify: no Biome-supported changed files\n'
fi

if [[ "$code_changed" == "1" ]]; then
  run_pnpm typecheck
fi

if [[ "$test_or_source_changed" == "1" ]]; then
  run_pnpm test:changed
else
  printf 'verify: no source or test changes; skipped changed-test selection\n'
fi

printf 'verify: changed checks passed\n'
