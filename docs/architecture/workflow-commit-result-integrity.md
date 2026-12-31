# Workflow completion result integrity

`commitWorkflowNodeCompletion` accepts only matching dispatch outcomes and ledger
records: `succeeded` pairs with a succeeded record, and `handler_failed` pairs
with a failed record. It checks this relationship before invoking the output copy
callback or the commit port, so the ledger and output map cannot describe different
execution results.

The helper captures the validated node identity and outcome before copying output
values. It builds independent ledger and nested output snapshots for the port and
for a successful return, using the caller's `copyOutput` contract for output
values. Mutations retained by a port cannot alter the returned replay state.
Failed nodes remain recorded without an output; successful outputs can be replayed
by dependent nodes.

Conflict and unknown acknowledgment behavior is unchanged: conflicts are returned,
and port exceptions produce `acknowledgement_unknown` without retrying. This
checkpoint remains an offline port contract; it does not add storage or activate
Temporal persistence.

`apps/worker/test/workflow-commit-result-integrity.test.ts` covers both mismatched
record/outcome combinations, mutation during copying, retained port arguments,
failed nodes without output, and successful dependent-node replay.
