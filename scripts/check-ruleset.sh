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

# The ruleset must apply to main: a ruleset that still exists with the right checks but
# excludes main or targets another branch leaves main unprotected.
if [ "$(jq -c '.target' <<<"$live")" != "$(jq -c '.target' "$RULESET")" ] ||
  [ "$(jq -S -c '.conditions' <<<"$live")" != "$(jq -S -c '.conditions' "$RULESET")" ]; then
  echo "FAIL: target or conditions differ from the export; the ruleset may not apply to main" >&2
  echo "expected target: $(jq -c '.target' "$RULESET"); conditions: $(jq -S -c '.conditions' "$RULESET")" >&2
  echo "actual   target: $(jq -c '.target' <<<"$live"); conditions: $(jq -S -c '.conditions' <<<"$live")" >&2
  exit 1
fi
echo "ok   target and conditions match the export"

# Effective rules on main must also carry the expected rule types and required checks.
if ! effective="$(gh api "repos/$REPO/rules/branches/main")"; then
  echo "FAIL: could not read effective rules on main for $REPO" >&2
  exit 1
fi
effective_checks="$(
  jq -r '.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context' <<<"$effective" |
    sort -u
)"
effective_rules="$(jq -r '.[].type' <<<"$effective" | sort -u)"
while IFS= read -r check; do
  if ! grep -qxF "$check" <<<"$effective_checks"; then
    echo "FAIL: required check '$check' is not enforced on main" >&2
    exit 1
  fi
done <<<"$expected_checks"
while IFS= read -r required; do
  if ! grep -qx "$required" <<<"$effective_rules"; then
    echo "FAIL: rule $required does not apply to main" >&2
    exit 1
  fi
done <<<"$expected_rules"
echo "ok   effective rules on main enforce the expected checks"

echo "ruleset $RULESET_NAME is active, applies to main, and matches the export."
