#!/usr/bin/env bash
# Apply the exported main-branch ruleset. Idempotent: updates by name if present.
set -euo pipefail

REPO="${REPO:-CompleteTech-Review/completetech-review}"
RULESET="${1:-.github/rulesets/main-protection.json}"

if [ ! -f "$RULESET" ]; then
  echo "ruleset file not found: $RULESET" >&2
  exit 1
fi

existing_id="$(
  gh api "repos/$REPO/rulesets" --jq '.[] | select(.name == "main-protection") | .id' 2>/dev/null || true
)"

if [ -n "$existing_id" ]; then
  echo "updating ruleset main-protection (id $existing_id)..."
  gh api --method PUT "repos/$REPO/rulesets/$existing_id" --input "$RULESET" >/dev/null
else
  echo "creating ruleset main-protection..."
  gh api --method POST "repos/$REPO/rulesets" --input "$RULESET" >/dev/null
fi

echo "ruleset applied. Current rules on main:"
gh api "repos/$REPO/rules/branches/main" \
  --jq '.[] | "  \(.type): \(.parameters.required_status_checks // [] | map(.context) | join(", "))"' 2>/dev/null ||
  gh api "repos/$REPO/rules/branches/main" --jq '.[].type' | sed 's/^/  /'
