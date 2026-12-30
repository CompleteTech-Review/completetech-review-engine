# dbt snapshot key drift

`checkDbtSnapshotKeyDrift` is an internal, offline comparison of caller-decoded dbt snapshot inventories for changes in the resolved `unique_key` used to match historical rows. Entries are matched strictly by dbt resource `unique_id`, keeping identically named snapshots in separate packages distinct, while preserving each declaration `source` (`file` and `line`).

## Supported subset

- Simple identifiers (`{ kind: 'identifier', value }`) and explicit ordered lists (`{ kind: 'list', values }`) are compared as ordered sequences of identifier components. A single identifier and a single-element list with the same identifier normalize to the same key.
- Component additions and removals (including duplicate components inside a composite list, compared as multisets) yield `components-changed` with sorted `addedComponents` and `removedComponents`.
- Pure order changes across identical multisets yield `reordered` with `reordered: true` and empty component deltas.
- Changes in `strategy` alone while `unique_key` is unchanged yield `unchanged`.
- Snapshots present only in `before` or only in `after` are reported separately in `removed` and `added` rather than in retained `observations`.
- Values typed as `sql-expression`, `unresolved-macro`, or `missing` produce `unknown-configuration` without making row-identity claims.
- Inputs are bounded to 1,000 snapshots per inventory, 32 key components per list, 512-character IDs and raw strings, 256-character file paths, and 128-character identifiers. All output collections are sorted deterministically with ASCII code-unit order and tagged `model_inferred`.

## Limits

- If either inventory has `complete: false`, comparisons and removal/addition claims are withheld and an `incomplete-inventory` diagnostic is returned.
- The helper does not parse raw SQL or Jinja, evaluate macros, inspect warehouse data, run dbt, or check source freshness, deletion handling, or incremental models.
- Package exports, live execution, and policy are unchanged. The caller is responsible for providing accurate, decoded inventories.
