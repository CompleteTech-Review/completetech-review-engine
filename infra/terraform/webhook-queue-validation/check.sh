#!/usr/bin/env bash
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/cache" "$work/home" "$work/repo/infra/terraform"
cp -R "$repo_root/infra/terraform/modules" "$work/repo/infra/terraform/"
cp -R "$repo_root/infra/terraform/webhook-queue-validation" "$work/repo/infra/terraform/"
if [[ -z "${TF_PLUGIN_CACHE_DIR:-}" ]]; then
  export TF_PLUGIN_CACHE_DIR="$work/cache"
else
  mkdir -p "$TF_PLUGIN_CACHE_DIR"
  export TF_PLUGIN_CACHE_DIR
fi
export HOME="$work/home" CHECKPOINT_DISABLE=1
export AWS_EC2_METADATA_DISABLED=true AWS_ACCESS_KEY_ID=testing AWS_SECRET_ACCESS_KEY=testing
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_REGION AWS_DEFAULT_REGION
export AWS_CONFIG_FILE="$work/home/config" AWS_SHARED_CREDENTIALS_FILE="$work/home/credentials"
validation="$work/repo/infra/terraform/webhook-queue-validation"
module="$work/repo/infra/terraform/modules/webhook-queue"
# Lifecycle is configuration-only, so inspect the copied source and exercise controls.
python3 "$validation/test_lifecycle.py" "$module/main.tf"
python3 "$validation/check_lifecycle.py" "$module/main.tf"
terraform fmt -check -recursive "$work/repo/infra/terraform"
terraform -chdir="$validation" init -backend=false -input=false -lockfile=readonly
terraform -chdir="$validation" validate
cp "$validation/.terraform.lock.hcl" "$module/.terraform.lock.hcl"
terraform -chdir="$module" init -backend=false -input=false -lockfile=readonly
terraform -chdir="$module" validate
terraform -chdir="$module" test
