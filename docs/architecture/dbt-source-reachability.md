# dbt source reachability comparison

`compareDbtSourceReachability` compares caller decoded base and head manifest inventories. It identifies model IDs present in both manifests that can reach a source ID in head but could not reach that same declared source ID in base. Each model/source relationship is emitted once, with a deterministic lexicographically smallest head path as its witness. New or removed source declarations are listed separately and are excluded from relationship additions, so declaration edits are not presented as newly added model dependencies. Models that exist only in head are not compared.

The comparison uses `projectDbtModelLineage` for its ID validation, inventory limits, graph traversal bound, and uncertainty diagnostics. A surviving model with any unresolved node, cycle, incomplete dependency inventory, or traversal-limit diagnostic is not assigned definitive relationship additions. Those diagnostics include whether the uncertainty came from base or head. Invalid inventories are rejected using the lineage helper's validation contract.

All relationships and diagnostics remain `model_inferred`: the result describes supplied manifest dependency references only. This is an offline projection. It does not parse SQL, inspect data, decide classifications, or run dbt, and it cannot establish that a model executed or accessed a source.
