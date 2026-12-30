# dbt exposure classification projection

`projectDbtExposureClassification` layers caller-normalized exposure IDs and direct model IDs over `projectDbtClassificationCoverage`. Exposure records, required source labels, and observed model labels must name the same inventory. The projection follows the supplied model dependency graph upstream from each exposure, deduplicates models reached through multiple paths, and reports missing labels with their source IDs for each model.

An exposure is affected when any reachable model has missing required labels or unresolved lineage/classification metadata. Unknown exposure model references are reported as unresolved nodes. Cycles, unresolved dependencies, incomplete dependency metadata, traversal limits, and missing model classification metadata remain diagnostics; the projection does not infer that missing information is safe. Exposures, models, missing labels, and diagnostics are returned in deterministic order.

All evidence remains `model_inferred`. This internal helper consumes normalized IDs and supplied metadata only. It does not parse SQL, inspect customer rows, select classifications, establish execution or data access, or conclude that an exposure leaked data.
