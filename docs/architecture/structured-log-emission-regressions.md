# Structured log emission regressions

`compareStructuredLogEmissionRegressions` applies `validateStructuredLogContract`
to the same caller-normalized `NormalizedLogEvent` observations against two
versioned `StructuredLogContractInventory` inputs (`before` and `after`). It
shows which existing log declarations become inconsistent when a structured
logging contract changes, without modifying runtime telemetry, schema policy or
the existing contract delta helper.

## Diagnostic classification

When both schema inventories are marked `complete: true`, diagnostics are matched
by the tuple `(event, location.path, location.line, field ?? null, code)`:

- `newFailures`: deterministic diagnostics (`missing-field`, `extra-field`,
  `type-mismatch`, `unknown-event`) present under `after` that did not occur
  with the same identity under `before`.
- `persistentFailures`: deterministic diagnostics present with the same identity
  under both `before` and `after`.
- `inconclusive`: `unknown-value` diagnostics from `after`, which are never
  classified as new or persistent failures.

Because `event` is part of the identity tuple, two distinct events sharing the
same source path and line are tracked independently. Diagnostics in every bucket
are deterministically sorted by path, line, event, field and code. Additive
unrelated optional fields produce no diagnostics.

If either inventory has `complete: false`, both contracts and the shared
observations are still validated first; on valid input the result returns
`status: 'inconclusive'` with empty `newFailures` and `persistentFailures` and
places any `after` diagnostics under `inconclusive`.

## Bounds and privacy

- Both validation passes inherit the bounds of `validateStructuredLogContract`:
  at most 1,000 contract events, 1,000 observed events, 10,000 total fields per
  pass, and 20,000 diagnostics.
- Invalid or excessive inputs throw a generic `invalid input` error without
  echoing raw field values, paths or identifiers.
- Reports carry identifiers, locations and diagnostic codes only; raw field
  values are never returned.

## Offline limits

Results carry `version`, `validatorVersion`, `beforeVersion`, `afterVersion` and
`evidenceCeiling: 'static_tool'`. This attribution is not an attestation that
any logs were emitted, that `promtool` or a sandbox tool ran, or that tests,
drills or load tests executed. Provenance, inventory completeness and snapshot
binding remain the caller's responsibility.
