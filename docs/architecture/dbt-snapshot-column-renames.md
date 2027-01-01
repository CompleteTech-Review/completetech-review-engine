# dbt snapshot column renames

`reviewDbtSnapshotColumnRenames` compares caller-normalized snapshots by exact
dbt `unique_id`. Each version supplies explicit logical metadata role to
resolved column name mappings, an output column inventory, and explicit
consumer references. Consumers are matched by their own exact `unique_id` and
the snapshot ID they reference, so same-named snapshots in separate packages
remain independent.

For a surviving consumer, a reference still using the prior name of a changed
role is reported only when the old name is absent from the complete new output
or is now mapped to another metadata role. A present old column not assigned to
another role is treated as a compatibility alias. A consumer updated to the new
name is not reported. The two findings distinguish `column-removed` from
`name-reused-for-different-role`.

Incomplete metadata mappings or output inventories suppress comparisons for
that snapshot. Incomplete consumer reference resolution suppresses that
consumer. Duplicate mappings and unresolved roles produce diagnostics instead
of a guessed conclusion. Malformed, duplicate snapshot IDs, invalid or
oversized normalized input is rejected. Results are deterministic and carry
the `model_inferred` evidence ceiling.

This helper consumes normalized, version-bound observations only. It does not
parse SQL, invoke dbt, establish runtime behavior, or claim snapshot history
deletion. Callers are responsible for correct extraction, version binding, and
completeness flags.
