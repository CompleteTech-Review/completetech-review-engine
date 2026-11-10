#!/usr/bin/env bash
# Bring up the local stack and seed the object store.
set -euo pipefail

cd "$(dirname "$0")/../.."

RETRIES="${RETRIES:-60}"
S3_BUCKET="${S3_BUCKET:-ctr-evidence}"

echo "starting postgres, temporal, temporal-ui and localstack..."
docker compose up -d postgres temporal temporal-ui localstack

echo "waiting for postgres..."
for _ in $(seq 1 "$RETRIES"); do
  if docker compose exec -T postgres pg_isready -U ctr -d ctr >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker compose exec -T postgres pg_isready -U ctr -d ctr

echo "waiting for localstack..."
for _ in $(seq 1 "$RETRIES"); do
  if curl -sf http://localhost:4566/_localstack/health >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -sf http://localhost:4566/_localstack/health >/dev/null
echo

echo "creating the ${S3_BUCKET} bucket (idempotent)..."
docker compose exec -T localstack \
  awslocal s3api create-bucket --bucket "$S3_BUCKET" --region us-east-1 >/dev/null 2>&1 || true
docker compose exec -T localstack awslocal s3api head-bucket --bucket "$S3_BUCKET"

echo "waiting for temporal..."
for _ in $(seq 1 "$RETRIES"); do
  if docker compose exec -T temporal \
    temporal operator cluster health --address temporal:7233 >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker compose exec -T temporal temporal operator cluster health --address temporal:7233

echo "waiting for temporal-ui..."
for _ in $(seq 1 "$RETRIES"); do
  if curl -sf http://localhost:8080 >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -sf http://localhost:8080 >/dev/null

# Migrate and load the synthetic billing fixtures. The URL is fixed here, not read from the
# environment, and the CLI accepts only loopback addresses. That guarantees loopback only.
# It does not prove the listener is the Compose postgres service. The `docker compose up` above
# is expected to bind 5432 for that service, and Docker normally refuses a port another process
# holds. Whether it does depends on Docker's port publishing and the listener's address family,
# which this repository has not verified. No live Docker daemon has been used to check it.
# The loader is the same one CI runs (`pnpm db:fixtures --target ci`).
LOCAL_DATABASE_URL="postgres://ctr:ctr@localhost:5432/ctr"
echo "applying migrations and loading billing fixtures (development target)..."
DATABASE_URL="$LOCAL_DATABASE_URL" pnpm db:migrate
DATABASE_URL="$LOCAL_DATABASE_URL" pnpm db:fixtures --target development

cat <<'EOF'

Local stack ready.

  Postgres        localhost:5432   ctr / ctr   database: ctr
  Temporal gRPC   localhost:7233
  Temporal UI     http://localhost:8080
  S3 (LocalStack) http://localhost:4566   bucket: ctr-evidence
  S3 credentials  test / test (LocalStack defaults, local only)
  Billing         synthetic fixtures loaded (ctr-fixture-* tenants, test data only)

Next: pnpm dev
EOF
