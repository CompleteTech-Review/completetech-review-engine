# dbt classified test failure storage

`compareDbtClassifiedTestStorage` compares retained test nodes by exact dbt `unique_id`. The caller supplies explicit classified model or source IDs and effective failure storage states. Only a transition from disabled to enabled storage is reported, and only when the head test is enabled. The result identifies the classified dependency and a deterministic manifest dependency path. Multiple paths to one dependency produce one finding with the lexicographically first path.

Effective storage is caller-resolved as `enabled` with an opaque identity, `disabled`, or `unavailable`. An unchanged enabled setting is not a transition. Unavailable settings and incomplete, unresolved, cyclic, or traversal-limited graph evidence remain diagnostic and cannot produce a finding. Graph traversal uses the bounded `projectDbtModelLineage` projection. Inputs are bounded to 5,000 nodes and sources per inventory.

Results are `model_inferred`: they describe supplied metadata only and do not establish that dbt ran or that records were stored. The helper does not connect to a database, inspect row contents, SQL, or connection details, resolve configuration inheritance, or decide which destinations are allowed. Callers must provide complete inventories and resolved effective settings.
