# Stale verdict write replay

This regression exercises `planStaleReviewDismissals` and
`recheckStaleReviewDismissals` with a test-local recording callback in
[`packages/review/test/stale-verdict-write-replay.test.ts`](../../packages/review/test/stale-verdict-write-replay.test.ts).

The fixture starts with two receipted bot verdicts on an older commit and an
unrelated human verdict. It plans both bot verdicts, refreshes inventory before
each simulated dismissal, and advances the head in the first callback. The
second selection receives a head-change replan result and never reaches the
recorder. A replay marks the first verdict dismissed and adds a bot verdict on
the current head; replanning and rechecking deliver only the remaining eligible
ID. An incomplete inventory also requires replanning without invoking the
callback.

## Limits

This is offline evidence for the planner and recheck helpers. It does not call
GitHub, use a GitHub transport, verify live inventory completeness or write
permissions, serialize concurrent publishers, or perform a real dismissal.
Production publisher wiring and live GitHub behavior remain unverified. No
approval policy is changed.
