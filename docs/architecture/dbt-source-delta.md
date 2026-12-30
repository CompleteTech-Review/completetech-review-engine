# dbt model source delta projection

`projectDbtModelSourceDelta` compares two caller-decoded manifest graphs for requested model IDs. It delegates graph traversal to `projectDbtModelLineage`, then compares the reachable source ID sets. A source that remains reachable through a different route is unchanged. Added and removed entries retain one route from the relevant manifest as a bounded witness.

Cycles, unresolved dependencies, incomplete dependency records and traversal-limit diagnostics are preserved with their before or after side. If either traversal is uncertain for a requested model, its added and removed lists are empty: the projection does not claim that any source was added or removed from partial knowledge. Diagnostics for one model do not affect other requested models. Each requested model and manifest side has its own traversal budget of 10,000 steps, so total traversal work is bounded by 20,000 steps per requested model across both manifests. Inputs retain the lineage helper's record and edge bounds.

Every result is `model_inferred`. The function does not run dbt, inspect SQL, execute queries or establish that data was accessed. It does not make privacy, classification, retention or deletion decisions.
