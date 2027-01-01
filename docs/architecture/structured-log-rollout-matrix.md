# Structured log rollout matrix

`buildStructuredLogRolloutMatrix` evaluates a staged structured log schema
rollout offline by applying `validateStructuredLogContract` to all four
combinations of paired contract inventories (`beforeContract`, `afterContract`)
and distinct normalized emission inventories (`beforeEmissions`,
`afterEmissions`). It stays internal to `@ctr/evidence` and does not choose a
deployment order, modify runtime telemetry, or contact external systems.

## Matrix cells and diagnostic classification

The result exposes all four validated combinations under `cells`:

- `beforeEmitterBeforeSchema`: `beforeEmissions` against `beforeContract`.
- `beforeEmitterAfterSchema`: `beforeEmissions` against `afterContract`.
- `afterEmitterBeforeSchema`: `afterEmissions` against `beforeContract`.
- `afterEmitterAfterSchema`: `afterEmissions` against `afterContract`.

Each cell preserves `contractVersion`, `validatorVersion`, all `diagnostics`,
`deterministicFailures` (`missing-field`, `extra-field`, `type-mismatch`,
`unknown-event`), and `inconclusive` (`unknown-value`).

Diagnostics are matched by the tuple
`(event, location.path, location.line, field ?? null, code)`. When all four
inventories are marked `complete: true`:

- `oldEmitterNewSchemaOnly`: deterministic failures in
  `beforeEmitterAfterSchema` that do not appear with the same identity in
  `beforeEmitterBeforeSchema`.
- `newEmitterOldSchemaOnly`: deterministic failures in
  `afterEmitterBeforeSchema` that do not appear with the same identity in
  `afterEmitterAfterSchema`.
- `sameVersionBeforeDefects`: deterministic failures in
  `beforeEmitterBeforeSchema`.
- `sameVersionAfterDefects`: deterministic failures in
  `afterEmitterAfterSchema`.
- `inconclusive`: deduplicated `unknown-value` diagnostics across the four
  cells.

Because `event` is part of the identity tuple, distinct events sharing the same
source path and line remain independent. Identical contracts and emissions yield
empty cross-version buckets while keeping any pre-existing same-version defects
visible.

If any inventory has `complete: false`, all four combinations are still
validated first; on valid input the result returns `status: 'inconclusive'` with
`missingInventories` naming every incomplete side, empty cross-version and
same-version buckets, and deduplicated cell diagnostics under `inconclusive`.

## Bounds and privacy

- Each of the four validation passes inherits the bounds of
  `validateStructuredLogContract`: at most 1,000 contract events, 1,000 observed
  events, 10,000 total fields per pass, and 20,000 diagnostics.
- Combined unique `inconclusive` output is also bounded at 20,000 diagnostics.
- Invalid, non-plain-object, duplicate or oversized inputs throw a generic
  `invalid input` error without echoing raw field values, paths or identifiers.
- Reports contain identifiers, source locations and diagnostic codes only; raw
  log values are never returned.

## Evidence limitations

Results carry `version`, `validatorVersion`, `beforeVersion`, `afterVersion` and
`evidenceCeiling: 'static_tool'`. This helper does not attest that logs were
emitted, that `promtool` or a sandboxed tool executed, or that tests, drills or
load tests ran. It does not recommend or enforce a deployment order. Provenance,
inventory completeness and snapshot binding remain the caller's responsibility.
