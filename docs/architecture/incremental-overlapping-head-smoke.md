# Overlapping incremental review heads

The [regression test](../../packages/review/test/incremental-overlapping-head-smoke.test.ts)
runs the [pinned example](../examples/workflow-incremental-v1.json) twice for
successive updates to one synthetic PR. The earlier head becomes the base of
the newer comparison. Both calls receive the same finding IDs and agent scopes.

The first diff touches `src/auth.ts` and selects auth, security and tests. The
next touches only `src/billing.ts` and selects billing, security and tests.
The caller records finding paths separately because the [planner](incremental-review.md)
takes only IDs and states. Both runs request all three open findings at their
own head, including the auth finding outside the newer diff. Both omit the
already closed finding.

## What the test checks

A deferred promise holds the earlier auth verification after a valid access
closure. The newer run settles while the earlier call trace stays unchanged.
When both succeed, the newer auth answer stays open even after the earlier
handler returns closed. Two failure cases deliver the other head's auth answer
to each run in turn, keeping the finding ID correct. A fourth case holds the
earlier security specialist until the newer run completes, then rejects it.

For each case the test first runs each head alone with the same responses and
faults. It checks the exact plan, ordered handler requests, stage trace,
outcome and verification list. The [runner](incremental-workflow-smoke.md)
keeps its ledger private, so the test [replays](workflow-graph-replay.md)
independently specified terminal records and compares the full graph. It
compares the overlapping runs with these isolated snapshots, checking the
newer result both before and after releasing the earlier call.

A failed verifier stage stops dispatch, prevents `finish` and returns no
verification records. Even a valid closure from an earlier request in that
stage supplies no evidence to the sibling.

## Limits

This offline fixture controls callback order in one process. It leaves worker
scheduling, cancellation, persistence, production finding updates and
publication outside the test. It assumes complete synthetic inputs and does
not establish ancestry, semantic resolution or real corpus coverage. The
workflow owner still needs to decide which findings and context can be reused
after a push and when a full review is required.
