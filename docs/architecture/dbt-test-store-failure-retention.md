# Retention for stored dbt test failures

`compareDbtTestStoreFailureRetention` is an internal, offline comparison in
`@ctr/evidence`. A classified model and its test output can have different
retention paths. For example, a test may move its output from
`warehouse.audit.orders` to `warehouse.scratch.orders` while the source
`warehouse.core.orders` remains covered. The new target needs its own coverage
observation.

## Comparison

Supply complete base and head inventories for distinct revisions of one
repository. Each inventory binds its attachments and classified models to that
revision. Coverage records must carry the same repository and revision.

- Use the [resolved test attachment](dbt-test-column-scope.md) contract.
  The same logical test must be enabled on both sides and retain its model ID
  and scope, including the exact column where applicable. Manifest test IDs
  may change. The caller identifies classified models and explicitly sets
  `requiresRetentionPath` for models whose test outputs require protection.
  Both revisions must have this requirement and observed source coverage.
- Supply `effectiveStoreFailures` after resolving dbt defaults, overrides and
  storage mode. Use `true` for persistence, `false` for no persistence and
  `null` for unresolved inheritance. Provide the declared `resultRelation`
  or `null` when unavailable. A target alone cannot establish persistence.
- Supply the [coverage status](retention-path-coverage.md) of the applicable
  path for each relation asset. Use exact, case-sensitive
  `database.schema.identifier` keys with letters, digits, underscores and
  hyphens in each component. The caller handles quoting, case normalization
  and policy applicability. Only explicit `missing` establishes a gap.

A finding requires head storage to be on with a missing path. Base storage
must have been off or its own target must have had an observed path. This
covers newly enabled storage, loss of coverage in place and retargeting. A
gap on both sides stays out of the results. Disabled, unmatched and differently
attached tests are outside the comparison.

For otherwise eligible tests, incomplete inventories, unresolved attachments
or storage, unavailable required targets and absent or unknown coverage yield
head test references in `uncomparableTestIds`. Findings include both test
references, the head source and result relations, and the previous result
relation (`null` when storage was off). Both lists follow logical test ID order.

## Limits

Each revision accepts up to 5,000 attachments, 5,000 classified models and
10,000 coverage records. IDs, column names and relation keys are limited to
512 characters. Duplicate manifest or logical test IDs, model IDs or coverage
assets within a revision, malformed inputs and mismatched pins raise a generic
error without including supplied values.

All evidence is `model_inferred`. The helper reads normalized metadata only.
It does not parse SQL, run dbt, access a warehouse or inspect rows. A finding
does not establish execution, the existence of failed rows, effective deletion
or compliance. The caller owns the accuracy and completeness of the inputs.
Sandbox integration, package exports and UI are unchanged.
