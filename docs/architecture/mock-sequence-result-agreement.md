# Mock sequence result agreement

The observed worker path runs the fixed mock stage and the observed mock stage
for the same review input. Before returning the second stage's publication, the
worker checks that both completed results name the input head and that their
stable review identity (run ID, tenant, repository, pull request number, and
head) agrees. It also checks that the top-level decision and embedded decision
outcome and blocking flag agree across stages.

If evidence differs, the sequence returns the existing failed and incomplete
result with `execution_failed`. It does not return the observed publication or
observations. Cancellation and deadline checks run before the agreement check,
so they retain precedence when a stage settles late. When evidence agrees, the
second stage remains the returned result, including its publication and
observations. The unobserved path still runs one stage.

This is an internal consistency check between two offline executions. It does
not change review policy or enable providers. `apps/worker/test/mock-sequence-result-agreement.test.ts`
covers controlled switched-head, identity, decision, matching blocking, and
cancellation cases. `apps/worker/test/mock-sequence-thread-replay.test.ts`
exercises successful results through the real bounded worker thread.
