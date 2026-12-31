# Remediation sibling node replay test

[`remediation-sibling-node-replay.test.ts`](../../apps/worker/test/remediation-sibling-node-replay.test.ts)
exercises `executeRemediationCycles` with two distinct pinned `re_review` nodes
(`re-review-a` and `re-review-b`) in the same run (`run-sibling-isolation`), a keyed
in-memory `CycleStore`, explicit promise barriers (no sleeps), and separate evidence
markers per node and cycle.

The test interleaves a node that resolves early on cycle 2 (`re-review-a`) with a
sibling node that exhausts a tighter `verificationCap: 2` (`re-review-b`). Both nodes
enter cycle 1 concurrently without blocking each other, a second caller is queued
against each key while cycle 1 is pending, and the second caller waits on the per-key
lock before replaying the terminal history without calling the verifier again. The
test verifies contiguous per-node cycle histories (`[1, 2]`), exact verifier counts
(`2` per node), interleaved execution order, and independent `resolved` and
`incomplete` results.

It then reconstructs a fresh keyed store from plain JSON records, replays both nodes
in reverse order (`re-review-b` then `re-review-a`) with zero verifier calls, and
confirms that a record transplanted from the sibling node—both raw and with `nodeId`
rewritten—is rejected with `Invalid cycle history` before verification runs and
without mutating stored records.

This is an offline unit test over a test-owned in-memory `CycleStore`. It does not
start a Temporal service, change the store implementation, introduce a new retry
policy, or prove durable cross-worker locking or persistence. Live Temporal wiring
and durable storage remain unverified and depend on the owner decisions tracked in
the remediation loop task.
