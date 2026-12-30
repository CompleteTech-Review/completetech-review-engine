# Parallel branch, consensus and finish integration

The worker integration test `apps/worker/test/branch-consensus-finish.test.ts`
uses `dispatchWorkflowBranch` to run three synthetic vote producers and then
dispatches the ready consensus node with `dispatchWorkflowNode`. The consensus
handler passes the actual predecessor outputs to `evaluateWorkflowConsensus`,
with a complete trusted roster. The test sends an open blocker with
`test_reproduced` evidence and a dissenting vote through consensus and the
built-in finish path; finish derives `changes_requested` from the policy
decision.

The same deterministic test reverses the child completion order, verifies that
an unavailable child leaves consensus waiting and can be restored on replay,
and confirms that a failed child prevents consensus and finish from running. It
also checks the nonblocking resolved finding control, handler call counts and
ledger readiness around the join and finish boundaries. All callbacks and
outputs are synthetic; no model access, durable writes or new consensus policy
are involved.
