# dbt classified lineage bypass

`projectDbtClassifiedLineageBypass` compares caller-decoded before and head dbt manifests for explicit model/source requirements. A requirement lists acceptable intermediate model IDs; the helper reports a head route that avoids all of them only when the source was already reachable before and the complete reachable source ID set is identical in both manifests. The before graph must have no bypass route, making the observation a newly available path.

Both traversals must be complete for the requested model. Cycles, unresolved references, missing dependency lists and traversal limits produce side-tagged `incomplete-lineage` diagnostics and suppress findings. A source must have a caller-supplied nonempty classification record marked complete; otherwise the helper returns `incomplete-classification`. The shortest bypass route is selected by edge count, then lexicographically by node IDs, independent of manifest ordering. Inputs follow the dbt lineage record and edge limits, with additional bounded requirement and classification inventories.

Results are capped at `model_inferred`. The helper is internal and offline: it does not run dbt, inspect SQL, infer transformation behavior, read data or establish that data moved. Callers provide the classification and the acceptable intermediate IDs and are responsible for their correctness and scope.
