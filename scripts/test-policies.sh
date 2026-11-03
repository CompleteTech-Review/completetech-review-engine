#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OPA_BIN="${OPA_BIN:-opa}"
if ! command -v "$OPA_BIN" >/dev/null 2>&1; then
  echo "opa is required; set OPA_BIN to the OPA executable" >&2
  exit 1
fi

exec "$OPA_BIN" test policies/examples --verbose
