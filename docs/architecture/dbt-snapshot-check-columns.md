# dbt snapshot check-column comparison

`compareDbtSnapshotCheckColumns` compares caller-normalized snapshot declarations in two dbt revisions. Snapshots match by package and exact resource `unique_id`, so namesakes in separate packages remain distinct. Explicit `check_cols` values are trimmed and case-folded into sets; declaration ordering and duplicate names do not affect the comparison. `all` expands only from a complete column inventory whose revision exactly matches the containing revision.

For a retained snapshot in two complete revisions, the report lists each base watched column absent from the head watched set. A complete head column inventory identifies physical column removal. Otherwise a strategy change is reported when the strategy differs, and remaining drops are reported as check-column changes. Missing, incomplete, or revision-mismatched inventory makes `all` unresolved and produces a diagnostic instead of a guessed watched set. Incomplete revisions do not produce comparison findings.

Each finding carries snapshot source coordinates and the revision-matched column source when supplied. Output ordering is deterministic, and every finding and diagnostic is `model_inferred`. This evidence describes declarations and supplied inventories only: it does not predict historical data loss, run dbt, inspect warehouse rows, or claim that CI ran. The caller is responsible for revision identity, inventory completeness and source attribution.

The internal helper caps each revision at 1,000 snapshots and the combined explicit check-column and inventory entries at 20,000. Identifiers and names are bounded to 512 characters; source paths are bounded to 256 characters. It remains internal to `@ctr/evidence` and does not change package exports or invoke external tools.
