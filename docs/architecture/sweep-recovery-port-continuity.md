# Open-PR recovery callback lifetime

[`createOpenPrSweep`](sweep-reader-lifetime.md) captures `enqueue` once per run.
Each call to [`createSweepRecoveryEnqueue`'s adapter](sweep-recovery-admission.md)
captures `resolvePullRequest`, `resolveSnapshot` and `admitOnce` once for that
head, before invoking the numbered PR lookup. All three methods receive the
original recovery ports object as `this`, including the two called by
`recoverOpenPullRequestHead`.

Replacing a method during lookup cannot redirect that head to another store.
The next enqueue reads the current methods, even within the same sweep. Binding
preserves the receiver but leaves its state mutable. A callback that consults
other fields on `this` can still see changes to those fields.

A missing or mismatched PR or snapshot counts as a failed head and never reaches
admission. A matching snapshot uses the existing `reviewRunProcessingKey` so a
webhook and sweep can reuse one run in a shared store.

The [offline tests](../../apps/worker/test/sweep-recovery-port-continuity.test.ts)
pause the PR lookup and replace the methods with ones backed by a second
in-memory store. The stores are independent to expose routing mistakes. Live
inventory, scheduling and a crash-safe handoff shared with webhooks remain
[production prerequisites](open-pr-sweep.md).
