# Open PR head changes during paginated recovery

`apps/worker/test/sweep-head-change-during-recovery.test.ts` drives the real
`createOpenPrSweep` coordinator through `createSweepRecoveryEnqueue` and
`recoverOpenPullRequestHead`. Its local atomic admission stand-in is shared by
the sweep adapter and a webhook-equivalent admission call. The fixture returns
head A on the first open-head page, admits head B through that webhook port
before returning the next page, and then lists B for the same repository and
pull number.

The test covers two snapshot conditions for A. In the stale-read case, resolving
A returns B's snapshot, so exact identity verification fails before sweep
admission. B is already present from the webhook and is counted as reused. In
the valid-capture case, A resolves to its own snapshot and is admitted by the
sweep; B is still reused from the webhook. Both cases assert the complete lookup
and snapshot identity sequence and then run two more sweeps, where B is reused
each time. A's stale snapshot produces one failed item and incomplete evidence;
the reporter breaks continuity. The valid case has one admitted head and
complete evidence. Neither case has two adjacent complete sweeps with positive
admission counts, so neither reports a consecutive missed-work alert.

The fake inventory guarantees its programmed page order, the head change
between those pages, and the returned repository and pull-number bindings. The
atomic admission stand-in guarantees one in-memory run per
`reviewRunProcessingKey` and shares that map between webhook and sweep calls.
It does not model GitHub pagination or consistency, database transactions,
durable workflow handoff, concurrent processes, or production scheduling.
