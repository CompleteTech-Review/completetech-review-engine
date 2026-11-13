#!/usr/bin/env bash
# Offline provider-schema and mocked-plan validation. Never performs a real apply.
set -euo pipefail
repo_root="$(cd "$(dirname "$0")/../../.." && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/webhook-queue-validation" "$work/modules/environment-substrate" "$work/modules/webhook-queue" "$work/validation/tests"
cp "$repo_root"/infra/terraform/modules/environment-substrate/*.tf "$work/modules/environment-substrate/"
cp "$repo_root"/infra/terraform/modules/webhook-queue/*.tf "$work/modules/webhook-queue/"
cp "$repo_root"/infra/terraform/webhook-queue-validation/check_lifecycle.py "$work/webhook-queue-validation/"
cp "$repo_root"/infra/terraform/environment-substrate-validation/*.py "$work/validation/"
cp "$repo_root"/infra/terraform/environment-substrate-validation/main.tf "$work/validation/"
cp "$repo_root"/infra/terraform/environment-substrate-validation/.terraform.lock.hcl "$work/validation/"
cp "$repo_root"/infra/terraform/environment-substrate-validation/tests/*.tftest.hcl "$work/validation/tests/"
# Ignore user CLI credentials/configuration. All test runs use mock_provider.
: > "$work/terraform.rc"
export TF_CLI_CONFIG_FILE="$work/terraform.rc" CHECKPOINT_DISABLE=1
export AWS_EC2_METADATA_DISABLED=true
unset AWS_PROFILE AWS_DEFAULT_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN AWS_WEB_IDENTITY_TOKEN_FILE AWS_ROLE_ARN
export AWS_CONFIG_FILE="$work/no-config" AWS_SHARED_CREDENTIALS_FILE="$work/no-credentials"
python3 "$work/validation/test_lifecycle.py" "$work/modules/environment-substrate/main.tf"
python3 "$work/validation/check_lifecycle.py" "$work/modules/environment-substrate/main.tf"
if [[ -z "${TF_PLUGIN_CACHE_DIR:-}" ]]; then
  export TF_PLUGIN_CACHE_DIR="$work/provider-cache"
  mkdir -p "$TF_PLUGIN_CACHE_DIR"
fi
terraform fmt -check -recursive "$work"
terraform -chdir="$work/validation" init -backend=false -input=false -lockfile=readonly
terraform -chdir="$work/validation" validate
terraform -chdir="$work/validation" test -no-color
python3 "$work/validation/test_transport.py" "$work/validation"
