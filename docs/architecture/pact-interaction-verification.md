# Pact interaction verification adapter boundary

Issue #510. `evaluatePactInteractionVerification` is an offline, internal
adapter in `@ctr/review` that maps normalized Pact provider verification
results into `evaluateApiShieldCi` without modifying evidence policy or adding
public package exports.

## Binding and attestation

- Callers must pass `complete: true` and explicit caller attestation
  (`attestation: { scopeVerified: true, executionVerified: true }`).
- Both associations and verification results must carry the exact
  `installationId`, `repositoryId`, and 40-character lowercase `headSha` of the
  request `scope`; stale heads and cross-repository records are rejected.
- Each result is matched strictly on the opaque 4-tuple
  `(consumer, provider, contractRevision, interactionId)` against an
  independent current review association. Interaction descriptions are never
  used for matching, and IDs are not trimmed or normalized.
- Duplicate result IDs, duplicate associations, associations pointing to
  unknown findings, and conflicting repeated statuses for the same interaction
  identity are rejected. Consistent repeated results with distinct IDs are
  accepted.

## Outcome classification

- `response_mismatch` with a matching current association is classified as
  `verified_response_mismatch` and passed to `evaluateApiShieldCi` as a failed
  `test` observation linked to that finding.
- `response_mismatch` without a matching association is classified as
  `unrelated_failed_contract` and passed as an unlinked failed `test`
  observation so it cannot promote any finding.
- `pending` and `setup_failure` are distinguished in `records` and passed as
  unlinked `skipped` observations so they neither promote a finding nor claim
  matching verification evidence.
- `passed` and `skipped` retain their status classification and link to the
  associated finding when present, without promoting evidence level.
- Empty `results` pass an empty evidence list to `evaluateApiShieldCi`, so both
  card and summary state plainly that no CI evidence is available for the head.

## Data minimization and limits

All schemas use `z.strictObject` with bounded lengths and array sizes.
Unexpected fields such as request or response bodies are rejected and never
emitted in results; descriptions are accepted only as optional normalized input
and omitted from output.

This module does not call Pact Broker, run verifiers, parse raw Pact reports,
authenticate callers, verify signatures, persist results, or publish reviews.
Production wiring, trusted provenance/execution attestation, and owner policy
decisions about allowed APIShield report fields outside customer CI remain open.
