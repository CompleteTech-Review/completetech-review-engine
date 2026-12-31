# dbt classified model test reachability

`compareDbtClassifiedTestReach` compares the reachability of surviving test IDs
from caller-selected classified model IDs in two decoded dbt manifest snapshots.
It joins by `unique_id`; display names and labels do not affect identity. A
test is direct when it depends on the classified model itself. It is indirect
when one of its model dependencies is downstream of that classified model.
Losses are emitted only when a test remains a test in both snapshots and its
prior direct or indirect reachability disappears. Each finding includes the
classified model, stable test ID, prior reach kind and one representative prior
dependency path. A surviving route in a diamond preserves reachability.

The helper uses `projectDbtModelLineage` to validate each normalized manifest
and its node and edge bounds, then builds one reverse model adjacency index per
snapshot and performs bounded breadth-first reachability. Cycles terminate by
visited-node tracking; paths are not enumerated. The total traversal and witness
work is capped at 100,000 steps. Incomplete inventory assertions, missing
dependency arrays, unresolved nodes or exhausted traversal suppress loss
claims and are returned as diagnostics. Multiple valid routes select the
shortest witness, then the lexicographically earliest path.

Results are `model_inferred` graph evidence. The caller supplies classification
selection and inventory completeness. This helper does not invoke dbt, inspect
SQL or data values, or establish that any test ran, passed, or tested current
data.
