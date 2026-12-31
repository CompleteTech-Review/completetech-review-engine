# dbt snapshot freshness source

`reviewDbtSnapshotFreshnessSources` checks whether a retained dbt snapshot can still
get its `updated_at` column from its bound model. This internal comparison uses
two normalized captures supplied by the caller. It returns one assessment per
snapshot `unique_id` present in both captures, sorted by exact ID. Added and
removed snapshots are outside the comparison.

## Inputs and matching

Both captures must be complete for a finding. Each snapshot must be enabled
and use the resolved `timestamp` strategy on both sides. For a direct reference,
the caller supplies `updated_at` with `kind: 'column'`, `modelId`, `modelVersion`,
`columnName` and the reference's source location. The caller resolves package
names, versions and identifier casing before comparison.

Each side independently looks up the exact pair of model `unique_id` and
`version`, then the exact name in that model's `outputs.columns`. Versions are
normalized strings. Use `null` only for an explicitly unversioned model. An
unknown version requires an unresolved reference. Another package, version
or model cannot supply a missing column by name.

## Interpreting the report

Only `missing-column` signals a new problem. The prior binding had a matching
output and the current binding has none. Both models must have complete output
inventories. For example, if a model replaces `modified_at` with `changed_at`,
keeping the snapshot pointed at `modified_at` yields `missing-column`. Updating
the reference to `changed_at` yields `binding-changed`. This also covers a model
or version switch where the new target supplies the column. The comparison
does not infer a rename from two names.

An identical, supplied binding yields `unchanged`. A column already absent in
the prior inventory yields `missing-in-before`. The report preserves both
snapshot locations, strategies, bindings and model locations, plus each
matched output column's location. Locations use a relative file and a positive
line number. An absent output has no location. A null location alone cannot
establish absence.

## Unsupported and incomplete cases

- Disabled snapshots and other strategies yield `disabled` or `non-timestamp`.
- A partial capture, unknown strategy (`null`), absent inventory (`outputs: null`)
  or inventory with `complete: false` yields `incomplete-capture`. A complete
  empty inventory explicitly declares zero outputs.
- Missing references (`null`), `kind: 'expression'` and `kind: 'unresolved'`
  yield `unresolved-reference`. Use these for computed expressions, unknown
  dependencies, ambiguous references and unsupported upstream types.
  A missing model or version yields `unresolved-model`.
- Duplicate snapshots, bound model versions or referenced output names yield
  `duplicate-identity`. Snapshot locations are sorted by file and line.
  If both sides have problems, the prior side's status takes precedence.

Each capture accepts up to 1,000 snapshots and 1,000 models, with up to
1,000 columns per model. Resource IDs are limited to 512 characters. Paths,
versions, strategies and column names are limited to 256 characters. Column
names use simple ASCII identifiers. Quoted or expression syntax is unsupported.
Malformed, sparse or oversized inputs raise `invalid normalized input`.

The report and each assessment are advisory `model_inferred` evidence.
The caller is responsible for accurate resolution and coverage. This helper
does not evaluate SQL or templates, run dbt, inspect warehouse rows or claim
CI verification. It cannot establish runtime freshness or historical data loss.
