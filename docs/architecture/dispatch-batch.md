# Offline fair dispatch batch planning

`planFairDispatchBatch` applies the existing `selectFairDispatch` policy repeatedly
to an already eligible backlog and a caller supplied global and endpoint capacity
snapshot. After each proposal, it increments the private global and endpoint
in-flight counts and removes that job from the private backlog before selecting
again. It returns selected job objects, the simulated remaining capacity, and the
last selected tenant cursor. Inputs are left unchanged.

The requested batch size must be from 1 through 1,000. Duplicate job IDs are
rejected across the entire supplied backlog, including jobs that would not fit in
the batch. Priority and stable input order within a tenant, endpoint eligibility,
and tenant cursor rotation come from `selectFairDispatch`. A capacity snapshot can
be stale by the time a caller acts on the result: the caller must still atomically
acquire global and endpoint capacity for each proposed job. This planner does not
reserve capacity or coordinate concurrent schedulers.

The deterministic sustained fixture keeps a busy tenant backlog, introduces small
tenants in alternating rounds, and makes one shared endpoint unavailable in the
first round. Later rounds show recovery after a release, within-tenant priority,
bounded batches, tenant rotation, and capacity limits in the returned plan. This
is an offline selection check, not a throughput or distributed contention test.
