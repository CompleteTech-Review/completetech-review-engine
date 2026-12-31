# dbt test severity delta

`compareDbtTestSeverityDelta` compares two caller-supplied, bounded, normalized dbt data-test inventories to identify retained tests that changed from `error` to `warn`. It is an internal helper in `@ctr/evidence` and does not change package exports.

## Input contract

Each inventory provides:

- `complete`: boolean declaring whether the caller extracted complete test coverage for that revision.
- `tests`: array of up to 5,000 normalized test records.

Each test record provides:

- `uniqueId`: stable test identifier (max 512 characters, restricted identifier syntax, no whitespace or raw SQL). Duplicate `uniqueId` values within an inventory are rejected.
- `attachedResourceId`: stable identifier of the attached resource (for example `model.analytics.orders`).
- `columnName` (optional): exact column name using the same bounded identifier syntax.
- `configState`: `'resolved'` or `'unresolved'`.
- `severity`: caller-resolved severity name when `configState` is `'resolved'`, normalized by trimming whitespace and lowercasing. Only `'error'` and `'warn'` are accepted; unsupported values are rejected. Must be `undefined` when `configState` is `'unresolved'`.
- `failureConditionDigest` (optional): opaque normalized identifier or digest representing custom failure conditions (no raw SQL).

## Comparison semantics

- Inventories are validated before completeness is checked, so malformed records, duplicate identifiers, unsupported severities, and over-limit inventories are always rejected.
- If either `base.complete` or `head.complete` is `false`, no downgrades are emitted and `uncomparable` contains `incomplete-base-inventory` or `incomplete-head-inventory`.
- Tests are matched only by exact `uniqueId`. Tests added in head or removed from base are not retained tests and produce no findings.
- A retained test whose `attachedResourceId` or `columnName` changed is reported in `uncomparable` as `attachment-changed` rather than as a downgrade.
- A retained test with `configState: 'unresolved'` on either side is reported in `uncomparable` as `unresolved-configuration` (with `side: 'base'` or `'head'`) rather than as a definite severity change.
- A retained test whose `failureConditionDigest` changed (including present on one side and absent on the other) is reported in `uncomparable` as `failure-condition-changed` rather than as a definite severity change.
- Only comparable, resolved retained tests with unchanged failure condition digests that transition from `error` to `warn` are emitted in `downgrades`, with precise `testId`, `modelId`, and optional `columnName` attribution. Unchanged (`error` -> `error`, `warn` -> `warn`) and strengthened (`warn` -> `error`) tests produce no findings.
- Outputs are sorted deterministically and carry `evidenceLevel: 'model_inferred'`.

## Bounds and limits

- Maximum 5,000 test records per inventory.
- Maximum 512 characters per `uniqueId`, `attachedResourceId`, `columnName`, and `failureConditionDigest`.
- Supported severity names: `error` and `warn` (case-insensitive after trimming whitespace).
- The helper does not parse or emit raw SQL, execute dbt or data tests, infer CI flags, or modify the dbt lineage functions.
- Because the result is `model_inferred`, it reports only what the caller-supplied normalized inventories declare and does not prove that tests or CI ran.
