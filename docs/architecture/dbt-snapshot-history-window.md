# dbt snapshot history window

`reviewDbtSnapshotHistoryWindow` compares caller supplied normalized dbt snapshot nodes from two manifests. Nodes are paired by exact `unique_id`, so snapshots with the same name in separate packages remain distinct. Only retained nodes are assessed, and the report includes both source locations, both resolved modes and a deterministic status.

The focused regression is `distinct-record-lost`: an enabled snapshot changes from explicit `hard_deletes: new_record`, which preserves a distinct deletion record, to explicit `hard_deletes: invalidate`, which invalidates the existing snapshot record. The reverse transition is reported separately. If either side is disabled, the result is `disabled`. A missing, legacy-only, or unrecognized mode is `inconclusive`; the legacy `invalidate_hard_deletes` setting is not treated as an effective resolved mode. Detection is therefore reported only when both sides are enabled and both modes are explicit.

The helper emits only normalized identifiers, modes, locations and statuses. It does not include SQL or row values, connect to a warehouse, infer whether historical records exist, or set retention policy. Results carry `model_inferred` evidence and describe supplied manifests only; they do not prove runtime behavior or a retention outcome.
