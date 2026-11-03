#!/usr/bin/env bash
# Verify that the local stack is running and reachable.
set -euo pipefail

cd "$(dirname "$0")/../.."

failures=0

check() {
  local name="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    printf 'ok   %s\n' "$name"
  else
    printf 'fail %s\n' "$name"
    failures=$((failures + 1))
  fi
}

check 'postgres' docker compose exec -T postgres pg_isready -U ctr -d ctr
check 'localstack health' curl -sf http://localhost:4566/_localstack/health
check 's3 bucket' docker compose exec -T localstack awslocal s3api head-bucket --bucket ctr-evidence
check 'temporal cluster' docker compose exec -T temporal temporal operator cluster health --address temporal:7233
check 'temporal ui' curl -sf http://localhost:8080

if [ "$failures" -ne 0 ]; then
  echo "$failures local service(s) failed; run 'docker compose logs' for details." >&2
  exit 1
fi

echo 'local stack is healthy.'
