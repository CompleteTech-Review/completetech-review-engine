# dbt exposure retention fit

`projectDbtExposureRetentionFit` links caller-normalized downstream dbt exposures to explicit retention requirements on classified upstream sources using `dbt-exposure-classification` dependency conventions. It reports newly reachable persistent materializations (`table` or `incremental`) whose supplied retention duration in days strictly exceeds a classified source's supplied `maxRetentionDays`.

Each witness preserves a deterministic path from the exposure through the persistent materialization to the source (`[exposureId, ..., materializationId, ..., sourceId]`). Duplicate paths for the same `(exposureId, materializationId, sourceId)` tuple are collapsed to the lexicographically smallest path with a `pathCount` recording how many distinct simple paths matched. Views and ephemeral models pass through to upstream persistent materializations and are not flagged themselves. Exact equality (`retentionDays === maxRetentionDays`) fits within limit.

When a `baseline` snapshot is supplied, triples already persistently reachable in the baseline are excluded so only newly reachable materializations (such as an exposure redirected to a retained copy or a model changing from `view`/`ephemeral` to `table`/`incremental`) are reported.

## Limits and evidence

- All evidence stays at the DataSteward Tier 0 ceiling (`model_inferred`).
- Incomplete metadata is never treated as safe: cycles, unresolved nodes, missing `depends_on.nodes`, traversal limits, missing materialization metadata, missing materialization retention, and missing source retention all produce deterministic diagnostics and mark the result incomplete (`status: 'inconclusive'` when no exceedance witness is found).
- This internal helper never invents retention rules, parses SQL, queries a warehouse, or initiates deletion. Inputs must be caller-supplied, bounded (node, edge, exposure, record, entry, and traversal limits), and consistent within each inventory ID.
- Package exports and live execution are unchanged.
