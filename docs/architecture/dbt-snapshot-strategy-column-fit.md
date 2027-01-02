# dbt snapshot strategy column fit

`reviewDbtSnapshotStrategyColumnFit` compares two caller-normalized captures. Snapshot
and upstream identities are dbt `unique_id` values. Each snapshot supplies its enabled
state, strategy, normalized `updated_at` value, direct dependency IDs, source location,
and a caller confirmation that it directly projects the upstream columns. Each upstream
supplies its source or model identity, source location, a completeness flag, and the
column names in its inventory. The capture also has a completeness flag. The caller is
responsible for decoding these records and confirming direct projection; the helper
does not parse SQL or query a warehouse.

A `updated-at-column-missing` diagnostic requires the same retained snapshot identity,
enabled timestamp strategy and unchanged simple column setting on both sides, exactly
one unchanged direct upstream identity, direct projection confirmed on both sides, and
complete inventories on both sides. The column must exist in the old inventory and be
absent from the new inventory. The result carries snapshot and upstream source
attribution and the exact upstream `unique_id`; identical column names on other sources
cannot match. Ambiguous lineage and incomplete inventories produce diagnostics without
claiming a binding loss. Expressions, check strategy snapshots and disabled snapshots
are outside the comparison.

Every diagnostic is `model_inferred`. It describes only the supplied normalized input;
it does not establish that dbt ran, that a warehouse relation has those columns, or that
snapshot execution failed. The caller must provide trustworthy complete inventories and
the direct-projection confirmation. No SQL, warehouse state, row data or runtime result
is inspected.
