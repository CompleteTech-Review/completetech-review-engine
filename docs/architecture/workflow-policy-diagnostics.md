# Workflow policy diagnostics

`POST /workflow-versions/validate` can receive an optional trusted
`workflowPolicyReader` through `buildApp`. The reader is called only after the
request passes authorization and the complete workflow document, including its
graph, parses successfully. It receives the authorized `x-tenant-id` and returns
a snapshot containing the same tenant ID, explicit required node types, and
per-node cost ceilings in micro-USD keyed by workflow node ID.

The endpoint reports `required_gate_missing` for each configured type absent from
the document and `node_cost_limit_exceeded` for each cost-bearing node whose
declared `maxCostMicrousd` is greater than its configured ceiling. Equality is
allowed. Costs are checked independently per node; the diagnostic does not infer
aggregate spend.

Missing readers, reader failures, malformed snapshots and snapshots for another
tenant leave `mandatory_gates_unavailable` and `budget_policy_unavailable` in the
response. A valid snapshot can resolve mandatory gate availability, but budget
policy remains unavailable because the reader supplies no tenant or run budgets.
Invalid documents do not invoke the reader and retain unavailable policy
diagnostics. Policy is never accepted from request data. `valid` and
`complete` remain false, and this route does not activate workflows or reserve
budget.
