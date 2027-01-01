# dbt test error coverage transfer

`compareDbtTestErrorCoverageTransfer` compares two caller-supplied, bounded, normalized dbt data-test inventories to find columns where the last `error`-level check moves away while a `warn`-level check of the same kind remains. It is an internal helper in `@ctr/evidence` and does not change package exports.

## Input contract

Each inventory provides:

- `complete`: boolean declaring whether the caller extracted complete test coverage for that revision.
- `tests`: array of up to 5,000 normalized test records.

Each test record extends `DbtTestSeverityRecord` from `dbt-test-severity-delta.ts` with caller-resolved test kind:

- `uniqueId`: stable test identifier (max 512 characters, restricted identifier syntax, no whitespace or raw SQL). Duplicate `uniqueId` values within an inventory are rejected.
- `attachedResourceId`: stable identifier of the attached resource (for example `model.analytics.orders`).
- `columnName` (optional): exact column name using the same bounded identifier syntax. Records without `columnName` are validated but excluded from column-level grouping.
- `testKind`: required caller-resolved test kind using the same bounded identifier syntax (for example `not_null`, `unique`, `accepted_values`, `relationships`, or `custom`).
- `configState`: `'resolved'` or `'unresolved'`.
- `severity`: caller-resolved severity name when `configState` is `'resolved'`, normalized by trimming whitespace and lowercasing. Only `'error'` and `'warn'` are accepted; unsupported values are rejected. Must be `undefined` when `configState` is `'unresolved'`.
- `failureConditionDigest` (optional): opaque normalized identifier or digest representing custom failure conditions (no raw SQL).

## Comparison semantics

- Inventories are validated before completeness is checked, so malformed records, duplicate identifiers, unsupported severities, and over-limit inventories are always rejected.
- If either `base.complete` or `head.complete` is `false`, no transfers are emitted and `uncertain` contains `incomplete-base-inventory` or `incomplete-head-inventory`.
- Active column tests are grouped by `(attachedResourceId, columnName, testKind)` across `base` and `head`. Identical column names on different models stay separate, and unrelated warnings (different `testKind` or different column) do not trigger transfers.
- Because grouping is by `(attachedResourceId, columnName, testKind)`, a renamed equivalent replacement retains coverage and swapping tests between two columns keeps coverage on both columns. Moving only one of two error tests also retains coverage.
- Any group containing `configState: 'unresolved'` is reported in `uncertain` as `unresolved-configuration` (with `side: 'base'` or `'head'`) rather than as a transfer.
- Any group containing a `custom` test without `failureConditionDigest` is reported in `uncertain` as `missing-failure-condition-identity` rather than as a transfer.
- When `head` retains an `error`-level test in a group with `failureConditionDigest` values present, at least one digest must match a `base` error test digest; otherwise the group is reported in `uncertain` as `failure-condition-mismatch`.
- When a group had one or more resolved `error` tests in `base`, has zero resolved `error` tests in `head`, and still has one or more resolved `warn` tests in `head`, a transfer entry is emitted with sorted `lostErrorTestIds` and `remainingWarnTestIds`.
- Outputs are sorted deterministically and carry `evidenceLevel: 'model_inferred'`.

## Evaluation corpus

`fixtures/evaluation/dbt-test-error-coverage-transfer-v1/corpus.json` contains seeded transfer cases, clean cases (two tests swapping columns, one of two error tests moving, renamed equivalent replacement, unrelated warning kind, identical column names on different models), and uncertainty cases (custom test without identity, unresolved configuration, incomplete inventory, and failure-condition digest mismatch).

The test suite labels each case independently by `(modelId, columnName, testKind)`, scores local precision and recall on the active scored cases, and tracks uncertain cases separately. External evaluation floors remain open and require owner approval under `#413` and replay integration under `#409`.

## Bounds and limits

- Maximum 5,000 test records per inventory.
- Maximum 512 characters per `uniqueId`, `attachedResourceId`, `columnName`, `testKind`, and `failureConditionDigest`.
- Supported severity names: `error` and `warn` (case-insensitive after trimming whitespace).
- The helper does not parse or execute SQL, run dbt or data tests, infer CI flags, or set enforcement policy.
- Because the result is `model_inferred`, it reports only what the caller-supplied normalized inventories declare and does not prove that tests or CI ran (§6A).
