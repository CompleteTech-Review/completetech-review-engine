# dbt model source delta projection

`projectDbtModelSourceDelta` compares two caller-decoded manifest graphs for requested model IDs. It delegates graph traversal to `projectDbtModelLineage`, then compares the reachable source ID sets. A source that remains reachable through a different route is unchanged. Added and removed entries retain one route from the relevant manifest as a bounded witness.

Cycles, unresolved dependencies, incomplete dependency records and traversal-limit diagnostics are preserved with their before or after side. If either traversal is uncertain for a requested model, its added and removed lists are empty: the projection does not claim that any source was added or removed from partial knowledge. Diagnostics for one model do not affect other requested models. Inputs and traversal retain the lineage helper's bounds.

Every result is `model_inferred`. The function does not run dbt, inspect SQL, execute queries or establish that data was accessed. It does not make privacy, classification, retention or deletion decisions.
