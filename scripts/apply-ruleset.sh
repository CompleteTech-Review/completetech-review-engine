#!/usr/bin/env bash
# Apply the exported main-branch ruleset. Idempotent: updates by name if present.
# Every lookup failure stops the script before any write is sent.
set -euo pipefail

REPO="${REPO:-CompleteTech-Review/completetech-review-engine}"
RULESET="${1:-.github/rulesets/main-protection.json}"
RULESET_NAME="main-protection"

if [ ! -f "$RULESET" ]; then
  echo "ruleset file not found: $RULESET" >&2
  exit 1
fi

if ! jq -e --arg name "$RULESET_NAME" '.name == $name' "$RULESET" >/dev/null; then
  echo "FAIL: $RULESET does not define ruleset $RULESET_NAME" >&2
  exit 1
fi

# A failed list call must not be read as "no ruleset exists" (that would POST a duplicate).
if ! listing="$(gh api "repos/$REPO/rulesets" --paginate --jq ".[] | select(.name == \"$RULESET_NAME\") | .id")"; then
  echo "FAIL: could not list rulesets for $REPO; nothing was written" >&2
  exit 1
fi

ids=()
while IFS= read -r id; do
  [ -n "$id" ] && ids+=("$id")
done <<<"$listing"

if [ "${#ids[@]}" -gt 1 ]; then
  echo "FAIL: ${#ids[@]} rulesets named $RULESET_NAME in $REPO; resolve manually. nothing was written" >&2
  exit 1
fi

# Build the payload in a temp file. bypass_actors is always sent explicitly: an empty
# list means no actor can bypass the ruleset, so the payload never relies on an
# omitted-field default.
payload="$(mktemp)"
trap 'rm -f "$payload"' EXIT
jq '.bypass_actors = (.bypass_actors // [])' "$RULESET" >"$payload"

if [ "${#ids[@]}" -eq 1 ]; then
  existing_id="${ids[0]}"
  echo "updating ruleset $RULESET_NAME (id $existing_id)..."
  response="$(gh api --method PUT "repos/$REPO/rulesets/$existing_id" --input "$payload")"
else
  echo "creating ruleset $RULESET_NAME..."
  response="$(gh api --method POST "repos/$REPO/rulesets" --input "$payload")"
fi

jq -r '"applied: ruleset \(.name) id=\(.id) enforcement=\(.enforcement)"' <<<"$response"
echo "verify read-only with: scripts/check-ruleset.sh"
