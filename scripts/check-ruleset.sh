#!/usr/bin/env bash
# Verify the live main-protection ruleset is active and matches the export.
# Read-only: issues GET requests only. Expectations are derived from the export.
set -euo pipefail

REPO="${REPO:-CompleteTech-Review/completetech-review-engine}"
RULESET="${1:-.github/rulesets/main-protection.json}"
RULESET_NAME="main-protection"

if [ ! -f "$RULESET" ]; then
  echo "FAIL: ruleset export not found: $RULESET" >&2
  exit 1
fi

# Single source of truth: required check names and rule types come from the export.
expected_checks="$(
  jq -r '.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context' "$RULESET" |
    sort
)"
expected_rules="$(jq -r '.rules[].type' "$RULESET" | sort -u)"
if [ -z "$expected_checks" ] || [ -z "$expected_rules" ]; then
  echo "FAIL: export $RULESET declares no rules or required checks" >&2
  exit 1
fi

# List failures must stop the check: an empty result is not the same as "absent".
if ! listing="$(gh api "repos/$REPO/rulesets" --paginate --jq ".[] | select(.name == \"$RULESET_NAME\") | .id")"; then
  echo "FAIL: could not list rulesets for $REPO" >&2
  exit 1
fi

ids=()
while IFS= read -r id; do
  [ -n "$id" ] && ids+=("$id")
done <<<"$listing"

if [ "${#ids[@]}" -eq 0 ]; then
  echo "FAIL: ruleset $RULESET_NAME is not present in $REPO" >&2
  exit 1
fi
if [ "${#ids[@]}" -gt 1 ]; then
  echo "FAIL: ${#ids[@]} rulesets named $RULESET_NAME in $REPO (ids: ${ids[*]})" >&2
  exit 1
fi
ruleset_id="${ids[0]}"

if ! live="$(gh api "repos/$REPO/rulesets/$ruleset_id")"; then
  echo "FAIL: could not read ruleset $ruleset_id in $REPO" >&2
  exit 1
fi

enforcement="$(jq -r '.enforcement' <<<"$live")"
echo "ruleset: $ruleset_id $enforcement"
if [ "$enforcement" != "active" ]; then
  echo "FAIL: enforcement is '$enforcement', expected 'active'" >&2
  exit 1
fi

actual_checks="$(
  jq -r '.rules[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context' <<<"$live" |
    sort
)"
if [ "$actual_checks" != "$expected_checks" ]; then
  echo "FAIL: required checks differ from the export" >&2
  echo "expected:" >&2
  printf '%s\n' "$expected_checks" | sed 's/^/  /' >&2
  echo "actual:" >&2
  printf '%s\n' "$actual_checks" | sed 's/^/  /' >&2
  exit 1
fi

live_rules="$(jq -r '.rules[].type' <<<"$live" | sort -u)"
while IFS= read -r required; do
  if ! grep -qx "$required" <<<"$live_rules"; then
    echo "FAIL: rule $required is not active on $RULESET_NAME" >&2
    exit 1
  fi
  echo "ok   $required"
done <<<"$expected_rules"

echo "ruleset $RULESET_NAME is active and matches the export."
