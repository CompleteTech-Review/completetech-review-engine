# Scoped receipt snapshots

`createMergeGroupScopedExecution` validates each specialist receipt against the selected agent and exact merge-group head. After validation, it copies those two identity fields into a newly owned frozen record before dispatching the next agent. A specialist may reuse or mutate its response object without changing an earlier completion. Results keep coordinator selection order, and a receipt with either identity wrong is reported as unfinished for its selected agent.

Offline coverage uses two agents selected by the old and new paths of a rename and one unrelated agent. It checks reused receipt buffers, mutation after both callbacks have completed, a wrong-head second response, exact completed and unfinished identities and order, and that scoped execution does not publish a check. Existing scoped execution coverage also checks cancellation, equal-tree reuse, coordinator outcomes and specialist failure.

These tests exercise the injected callback and synthetic check writer only. They do not establish callback provenance, live GitHub authorization, merge-queue dispatch, durable leases, review-result reconciliation, changed-tree publication or live system behavior. Those runtime and trust boundaries remain the caller's responsibility.
