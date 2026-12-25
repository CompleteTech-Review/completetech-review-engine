# Reference review reconciliation

The local reference worker periodically scans its configured tenant, namespace and
queues for started handoffs without a recorded transport outcome. It describes the
pinned Temporal run and verifies workflow identity, queue, memo and the actual
first history input before accepting a recognized terminal status. Missing,
unknown, continued-as-new or unverifiable executions remain unresolved. The
scan is bounded and runs independently of activity processing.

Reconciliation takes the same tenant-scoped locks in the same order as execution.
A failure, cancellation, timeout or termination moves an admitted, queued or
running review without an execution receipt to a terminal status with decision
`incomplete`. The transaction creates no execution receipt or usage event.
When a review has already committed, its decision stands. The separate immutable
transport outcome records the Temporal result. A completed transport by itself
leaves a review without evidence unresolved. Identical observations replay and
conflicting observations fail.

## Operator checks

Apply migration 0069 before starting the updated local reference worker. Its
execution login already needs access to review runs, pull requests, execution
evidence and handoffs. Grant SELECT on the three columns `reference_id`,
`tenant_id` and `run_id` of `webhook_workflow_receipts` and grant SELECT and
INSERT on `review_transport_outcomes`. Keep the execution login separate from
the queue consumer and migration owner. The owned queue fixture demonstrates
these grants.

The scan processes up to 50 eligible handoffs per page and waits five seconds
between pages. The worker logs `review_transport_reconciliation` with
`unavailable` on the first failing page and `recovered` when a later page
succeeds. Check the grants, schema and Temporal service if the warning persists.
Review execution continues during a scan failure. An unpinned start remains
with handoff recovery. If history is missing, the scan cannot establish an
outcome.

To roll back, stop the new worker and restore the previous version. Retain
the outcome table when populated. The inverse migration requires the table
owner and refuses to discard retained observations.
