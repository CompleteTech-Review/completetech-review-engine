# Temporal handoff adapter

This library provides the `queued-mock-v1` reference contract and a bounded Temporal start and reconciliation adapter. It does not consume SQS, persist state, run a worker, or prove a review completed. It is a source preparation slice for #438 and #341; both remain open.

`@ctr/queue` owns the canonical `WorkflowHandoff` and ordered `workflowHandoffInput` / `workflowHandoffDigest` contract. A future durable store and worker must import this contract rather than create another copy. The future store must durably commit the first attempt before passing a `starting` record to the adapter, preserve the same deterministic workflow ID, digest and run identity, and record confirmation before any queue acknowledgement. A `started` record whose execution cannot be found must never be recreated. A `cancelled` record must never start. Uncertain results are not proof of failure or permission to refund.

The adapter checks namespace retention and the bounded first-attempt window before starting, and reconciles against workflow type, queue, memo, run ID and the actual first Started-event input. Its result certifies the execution identity, not a successful business review. The callers and storage needed to uphold this contract are not included; their future integration needs separately validated admission, migrations, real-role database tests and owned service tests.

This source derives from PR #1098 by Timothy Wayne Gregg (CompleteDotTech), in particular commits `7773573981900a52ad13c338b76f8b5571b4004d` and `96c45b23406f8cbcbf702dbcab4eb21c98d18eb1`. The shared contract was extracted from that PR's database module and imports were adapted; the original PR remains open and is not superseded by this library slice.
