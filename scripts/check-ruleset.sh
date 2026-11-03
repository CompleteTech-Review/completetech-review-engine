#!/usr/bin/env bash
# Verify the exported ruleset is active and its required checks match the export.
set -euo pipefail

REPO="${REPO:-CompleteTech-Review/completetech-review}"
EXPECTED_CHECKS="Lint, typecheck, test, build
Analyze TypeScript (typescript)
Workflow lint
Database migrations"

ruleset="$(
  gh api "repos/$REPO/rulesets" \
    --jq '.[] | select(.name == "main-protection") | "\(.id) \(.enforcement)"'
)"

if [ -z "$ruleset" ]; then
  echo "FAIL: ruleset main-protection is not present" >&2
  exit 1
fi
echo "ruleset: $ruleset"

actual_checks="$(
  gh api "repos/$REPO/rules/branches/main" \
    --jq '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context' |
    sort
)"
expected_checks="$(printf '%s\n' "$EXPECTED_CHECKS" | sort)"

if [ "$actual_checks" != "$expected_checks" ]; then
  echo "FAIL: required checks differ from the export" >&2
  echo "expected:" >&2
  printf '%s\n' "$expected_checks" | sed 's/^/  /' >&2
  echo "actual:" >&2
  printf '%s\n' "$actual_checks" | sed 's/^/  /' >&2
  exit 1
fi

for required in deletion non_fast_forward required_linear_history pull_request required_status_checks; do
  if ! gh api "repos/$REPO/rules/branches/main" --jq '.[].type' | grep -qx "$required"; then
    echo "FAIL: rule $required is not active on main" >&2
    exit 1
  fi
  echo "ok   $required"
done

echo "ruleset main-protection is active and matches the export."
