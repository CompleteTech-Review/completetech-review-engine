# Loop projection width

`compareLoopProjectionWidth` is an internal offline comparator in
`@ctr/evidence` that detects repeated reads switching from an explicit field
selection to fetching the whole record (`wildcard`). It follows the
`loop-data-access` conventions and matches normalized observations across
revisions using stable `functionIdentity`, `siteIdentity`, and
`dataSourceIdentity` tuples.

## Supported inputs

- `before` and `after`: caller-normalized snapshots with a `complete` boolean
  and up to 10,000 `sites`. Each site carries stable `functionIdentity`,
  `siteIdentity`, and `dataSourceIdentity`, a display `functionName`, a
  validated relative `file` path, a positive safe-integer `line`, a
  `multiplicity` (`unknown`, `single`, or `repeated`), and a `selection`:
  - `{ kind: 'explicit', fields: string[] }`: non-empty list of unique field
    names (at most 1,000 entries, each up to 256 characters).
  - `{ kind: 'wildcard' }`: fetches the whole record; `fields` must be omitted.
  - `{ kind: 'dynamic' }`: selection cannot be resolved statically; `fields`
    must be omitted.
- `fieldInventories`: an independently supplied list of up to 10,000 data
  source field inventories, each with `dataSourceIdentity`, `complete`, and
  unique field names only (at most 1,000 entries). Record values are not
  accepted or returned.

Duplicate site tuples, duplicate data source inventories, contradictory
`functionName` values within one snapshot, duplicate field names, malformed
paths, and unexpected `fields` on non-explicit selections are rejected.

## Behavior

- Incomplete `before` or `after` snapshots return `status: 'inconclusive'` with
  reason `incomplete-snapshot` and do not compare partial contents.
- Only sites present as `repeated` in both snapshots and switching from
  `explicit` are evaluated. Single reads, unknown multiplicity reads, and
  explicit-to-explicit changes produce no diagnostic.
- Switching from `explicit` to `dynamic` produces an `inconclusive` diagnostic
  with reason `unknown-dynamic-select`, keeping unresolved dynamic selects
  distinct from confirmed widening.
- Switching from `dynamic` to `wildcard` also produces an `inconclusive`
  diagnostic with reason `unknown-dynamic-select`, because the prior field
  coverage cannot be established.
- Switching from `explicit` to `wildcard` requires a complete field inventory
  for the matching `dataSourceIdentity`. A missing inventory yields
  `missing-schema`; an incomplete inventory yields `incomplete-schema`.
- If the prior explicit selection contains a field absent from the complete
  inventory (for example, after a field rename without a matching schema), the
  comparison yields `inconclusive` with reason `unmatched-prior-field` instead
  of claiming widening.
- When all prior explicit fields are present in the complete inventory, any
  additional fields in sorted order establish `projection-widened`. Identical
  coverage produces no diagnostic.
- Output lists at most `MAX_ADDED_FIELDS_OUTPUT` (50) added field names along
  with `addedFieldCount` and `addedFieldsTruncated`. Only field names and
  counts are returned; values are never emitted.

## Limits

Every result remains `model_inferred`. This offline comparator does not inspect
or execute code, validate caller-supplied identities or schema completeness,
measure query latency, estimate bandwidth, or make any runtime performance
claim.
