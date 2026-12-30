# dbt lineage cycle comparison

`compareDbtLineageCycles` compares cyclic dependencies across complete caller-decoded base and head dbt manifest snapshots. It delegates ID validation, inventory limits, graph traversal, and cycle detection to `projectDbtModelLineage` without running dbt, parsing SQL, or replacing the existing lineage traversal. The helper stays internal to `@ctr/evidence`.

## Supported subset

- Accepts normalized `{ nodes, sources }` manifest envelopes using the same node and source shapes supported by `projectDbtModelLineage` (`unique_id`, `resource_type`, and optional `depends_on.nodes`).
- Groups equivalent cycle observations across different starting models and repeated paths by the sorted unique node IDs participating in the cycle (`key`).
- Canonicalizes each cycle's `witness` path by rotating closed loops to start at the lexicographically smallest node ID, keeping output ordering deterministic across input reorderings.
- Distinguishes cycle members (`node_ids` and model-only `model_ids`) from downstream models that merely depend on a cycle (`dependent_model_ids`).
- Classifies each head cycle group as `existing` when the same cycle key was observed in base, `uncertain` when prior base lineage had an `unresolved-node`, `incomplete-input`, or `traversal-limit` diagnostic for a relevant model, or `new` otherwise.
- Retains `newlyCyclicModelIds` (models in `new` cycles that were not cyclic in base), `dependentModelIds` (downstream models that depend on a cycle without belonging to any head cycle), and side-tagged non-cycle `diagnostics` (`unresolved-node`, `incomplete-input`, `traversal-limit`) for review.

## Limitations

- All results and diagnostics remain `model_inferred`: the comparison inspects supplied manifest dependency references only and does not verify runtime execution, SQL logic, or warehouse state.
- Cycle grouping follows `projectDbtModelLineage`'s unique sorted node-ID key, so distinct directed loops over the exact same node set share one group key and select the lexicographically smallest canonical witness.
- Traversal is bounded by `projectDbtModelLineage`'s limits (5,000 total records, 20,000 edges, 10,000 steps). When traversal stops early or inputs are incomplete/unresolved on the head side, cycles not yet reached cannot be ruled out; diagnostics are retained for inspection.
