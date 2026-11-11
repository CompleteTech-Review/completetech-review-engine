#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cache" "$work/home" "$work/repo/infra/terraform"
cp -R "$repo_root/infra/terraform/modules" "$work/repo/infra/terraform/"
cp -R "$repo_root/infra/terraform/webhook-queue-validation" "$work/repo/infra/terraform/"
export HOME="$work/home" TF_PLUGIN_CACHE_DIR="$work/cache" CHECKPOINT_DISABLE=1
export AWS_EC2_METADATA_DISABLED=true AWS_ACCESS_KEY_ID=testing AWS_SECRET_ACCESS_KEY=testing
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_REGION AWS_DEFAULT_REGION
export AWS_CONFIG_FILE="$work/home/config" AWS_SHARED_CREDENTIALS_FILE="$work/home/credentials"
validation="$work/repo/infra/terraform/webhook-queue-validation"
module="$work/repo/infra/terraform/modules/webhook-queue"
# Lifecycle rules are configuration-only and cannot be inspected through plan values.
python3 - "$module/main.tf" <<'PYCODE'
import pathlib, re, sys
source = pathlib.Path(sys.argv[1]).read_text()
for name in ("source", "dlq"):
    match = re.search(r'resource "aws_sqs_queue" "' + name + r'"\s*\{(.*?)(?=\nresource |\Z)', source, re.S)
    if not match or not re.search(r'lifecycle\s*\{\s*prevent_destroy\s*=\s*true\b', match.group(1)):
        raise SystemExit(f"missing prevent_destroy on {name}")
PYCODE
terraform fmt -check -recursive "$work/repo/infra/terraform"
terraform -chdir="$validation" init -backend=false -input=false -lockfile=readonly
terraform -chdir="$validation" validate
cp "$validation/.terraform.lock.hcl" "$module/.terraform.lock.hcl"
terraform -chdir="$module" init -backend=false -input=false -lockfile=readonly
terraform -chdir="$module" validate
terraform -chdir="$module" test
