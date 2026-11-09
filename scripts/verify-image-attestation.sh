#!/usr/bin/env bash
# Verify the build-provenance attestation of one pushed image digest against the exact
# publish run that produced it: this repository's images.yml, the ref and the commit
# the run used, and the digest the push returned. Called by the publish job in
# .github/workflows/images.yml, after the attestation is written and before the digest
# is recorded. Every input is validated before gh runs; any mismatch fails the job.
#
# Usage: verify-image-attestation.sh IMAGE DIGEST REPOSITORY SOURCE_REF SOURCE_SHA
#   IMAGE       ctr-api | ctr-worker | ctr-web
#   DIGEST      sha256:<64 lowercase hex>
#   REPOSITORY  <owner>/<repo>
#   SOURCE_REF  refs/heads/<name> or refs/tags/<name>, where <name> is any name that
#               `git check-ref-format` accepts (the run's github.ref)
#   SOURCE_SHA  40 lowercase hex (the run's github.sha)
#
# gh authenticates with GH_TOKEN, which the workflow sets to its GITHUB_TOKEN. Reading
# the image from GHCR needs registry read access, which the publish job already has.
# gh must be 2.102.0 or later: earlier releases match --signer-workflow by prefix only,
# so they would accept a signer whose path merely starts with images.yml.
set -euo pipefail

OIDC_ISSUER="https://token.actions.githubusercontent.com"
PREDICATE_TYPE="https://slsa.dev/provenance/v1"
SIGNER_PATH=".github/workflows/images.yml"
REGISTRY_PREFIX="ghcr.io/completetech-review"
MIN_GH_VERSION="2.102.0"

usage() {
  echo "usage: $0 IMAGE DIGEST REPOSITORY SOURCE_REF SOURCE_SHA" >&2
}

fail() {
  echo "FAIL: $*" >&2
  exit 1
}

# gh_version_at_least MAJOR MINOR PATCH WANT_MAJOR WANT_MINOR WANT_PATCH
# Compares dotted versions component by component as base-10 integers, so 2.10.0 is
# older than 2.102.0 and a leading zero cannot be read as octal.
gh_version_at_least() {
  local -a have=("$((10#$1))" "$((10#$2))" "$((10#$3))")
  local -a want=("$((10#$4))" "$((10#$5))" "$((10#$6))")
  local i
  for i in 0 1 2; do
    if ((have[i] > want[i])); then
      return 0
    fi
    if ((have[i] < want[i])); then
      return 1
    fi
  done
  return 0
}

if [ "$#" -ne 5 ]; then
  usage
  echo "FAIL: expected 5 arguments, got $#" >&2
  exit 2
fi

image="$1"
digest="$2"
repository="$3"
source_ref="$4"
source_sha="$5"

# Patterns are anchored. A value that starts with '-' or contains whitespace, '$', ';',
# '@', or a newline cannot reach gh as an option or a second argument.
if ! [[ "$image" =~ ^ctr-(api|worker|web)$ ]]; then
  fail "image must be ctr-api, ctr-worker or ctr-web (got: $image)"
fi
if ! [[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
  fail "digest must be sha256:<64 lowercase hex> (got: $digest)"
fi
if ! [[ "$repository" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
  fail "repository must be <owner>/<repo> (got: $repository)"
fi
if ! [[ "$source_sha" =~ ^[0-9a-f]{40}$ ]]; then
  fail "source sha must be 40 lowercase hex characters (got: $source_sha)"
fi

# The ref is checked in two steps. The prefix limits it to a branch or a tag. Git's own
# grammar then decides which names are valid, so names with '+', '@', '%', '#' or
# non-ASCII characters are accepted, and names with '..', '~', ':', '*', '\' or
# control characters are rejected. Git is required; without it the ref cannot be checked.
if ! [[ "$source_ref" =~ ^refs/(heads|tags)/.+$ ]] || [[ "$source_ref" == *[[:cntrl:]]* ]]; then
  fail "source ref must be refs/heads/<name> or refs/tags/<name> with no control characters (got: $source_ref)"
fi
if ! command -v git >/dev/null 2>&1; then
  fail "git not found on PATH; it is needed to check the source ref"
fi
if ! git check-ref-format "$source_ref" >/dev/null 2>&1; then
  fail "source ref is not a valid Git ref name (got: $source_ref)"
fi

if ! command -v gh >/dev/null 2>&1; then
  fail "gh CLI not found on PATH"
fi

# The version check runs before any verification. Only the first line is read.
if ! gh_banner="$(gh --version 2>/dev/null)"; then
  fail "gh --version failed; cannot confirm gh >= $MIN_GH_VERSION"
fi
gh_first_line="${gh_banner%%$'\n'*}"
if ! [[ "$gh_first_line" =~ ^gh\ version\ ([0-9]+)\.([0-9]+)\.([0-9]+)( |$) ]]; then
  fail "could not read the gh version from: $gh_first_line"
fi
IFS=. read -r want_major want_minor want_patch <<<"$MIN_GH_VERSION"
if ! gh_version_at_least "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" \
  "$want_major" "$want_minor" "$want_patch"; then
  fail "gh ${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]} is older than $MIN_GH_VERSION; --signer-workflow would match by prefix only"
fi

# The expected signer is images.yml in the repository being verified. gh compares it to
# the signing workflow recorded in the attestation certificate and fails on any other.
signer_workflow="$repository/$SIGNER_PATH"

gh attestation verify "oci://$REGISTRY_PREFIX/$image@$digest" \
  --repo "$repository" \
  --signer-workflow "$signer_workflow" \
  --source-ref "$source_ref" \
  --source-digest "$source_sha" \
  --cert-oidc-issuer "$OIDC_ISSUER" \
  --predicate-type "$PREDICATE_TYPE"

echo "verified $REGISTRY_PREFIX/$image@$digest: signer $signer_workflow, source $source_ref at $source_sha"
