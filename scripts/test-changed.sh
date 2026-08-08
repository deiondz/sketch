#!/usr/bin/env bash
set -euo pipefail

package="${1:-}"
case "$package" in
  server|web) ;;
  *)
    printf 'Usage: %s <server|web>\n' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
package_root="packages/$package"

cd "$repo_root"

targets=()
include_integration=0
run_full=0
while IFS= read -r path; do
  [[ -n "$path" ]] || continue
  case "$path" in
    "$package_root"/src/*.ts|"$package_root"/src/*.tsx|"$package_root"/src/*.js|"$package_root"/src/*.jsx)
      target="${path#"$package_root"/}"
      case "$target" in
        *.integration.test.ts|*.integration.test.tsx)
          include_integration=1
          ;;
      esac
      if [[ -e "$path" ]]; then
        targets+=("$target")
      else
        run_full=1
      fi
      ;;
    packages/shared/src/*|packages/ui/src/*|packages/*/package.json|package.json|pnpm-lock.yaml|pnpm-workspace.yaml|tsconfig*.json|packages/*/tsconfig*.json|packages/*/*.config.*|*.config.*|scripts/*|.node-version|.npmrc|.husky/*)
      run_full=1
      ;;
  esac
done < <(
  {
    git diff --name-only --diff-filter=ACMRD
    git diff --cached --name-only --diff-filter=ACMRD
    git ls-files --others --exclude-standard
  } | sort -u
)

projects=(--project unit --project unit-isolated)
if [[ "$include_integration" == "1" ]]; then
  projects+=(--project integration)
fi

if [[ "$run_full" == "1" ]]; then
  printf 'test:changed[%s]: running full package test suite for dependency, config, or deleted-path changes\n' "$package"
  cd "$repo_root/$package_root"
  bash "$repo_root/scripts/with-node-version.sh" vitest run "${projects[@]}" --passWithNoTests
  exit 0
fi

if [[ ${#targets[@]} -eq 0 ]]; then
  printf 'test:changed[%s]: no changed source or test files\n' "$package"
  exit 0
fi

printf 'test:changed[%s]: resolving %s changed path(s)\n' "$package" "${#targets[@]}"
cd "$repo_root/$package_root"
bash "$repo_root/scripts/with-node-version.sh" vitest related --run "${projects[@]}" --passWithNoTests "${targets[@]}"
