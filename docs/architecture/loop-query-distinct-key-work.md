# Loop query distinct key work

`compareLoopQueryDistinctKeyWork` compares caller-normalized batched read
observations for one stable, explicitly repeatable read and one iteration scope.
Each workload carries stable opaque identities for its enclosing iteration scope,
call site, read operation, tenant, and predicate, together with source path and
line, explicit repeatability and intervening-write flags, and a list of batches
containing bounded normalized opaque key identities.

Within each batch, duplicate keys are collapsed to a set before counting. The
comparator computes:

- `distinctPerBatchWork`: sum of distinct key counts across all batches.
- `distinctUnionWork`: size of the union of distinct keys across all batches.
- `redundantKeyWork`: `distinctPerBatchWork - distinctUnionWork`.

Repeated keys confined to a single batch produce zero redundant key work. Overlap
across multiple batches increases `redundantKeyWork` independently of batch or
workload ordering. Workloads are paired only when all five identities match
(`scopeIdentity`, `siteIdentity`, `readIdentity`, `tenantIdentity`, and
`predicateIdentity`), so separate tenants or predicates are never combined or
compared against each other.

A `redundant-key-work-increased` diagnostic is emitted only when both matched
workloads are explicitly `repeatable`, have `interveningWrite: 'none'`, have
complete key lists, and `after.redundantKeyWork` exceeds
`before.redundantKeyWork`. Non-repeatable reads and workloads with an
intervening write are skipped. Incomplete snapshots, incomplete batch lists,
missing key lists or entries (`null`), and `unknown` repeatability or
intervening-write states return an `inconclusive` diagnostic.

Inputs are strictly validated and bounded (1,000 workloads per snapshot, 1,000
batches per workload, 1,000 keys per batch, 10,000 key entries per workload,
50,000 key entries per snapshot, and 1,000 emitted diagnostics). Source paths
and opaque identities are bounded and reject control characters and traversal
segments. Output ordering is deterministic by code-unit comparison over the five
identity fields.

Every result is `model_inferred` and returns counts and call sites only. This
offline comparison does not inspect or execute code, emit raw lookup keys,
estimate latency, or recommend caching mutable reads. Identity stability,
normalization, repeatability, and write-free scope boundaries remain caller
responsibilities.
