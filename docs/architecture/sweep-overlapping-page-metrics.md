# Overlapping open-head page metrics

`apps/worker/test/sweep-overlapping-page-metrics.test.ts` exercises consecutive
overlapping open-head pages through the existing offline recovery and reporting
composition: `createOpenPrSweep`, `createSweepRecoveryEnqueue`, and
`createSweepReporter`, backed by a fake atomic admission map keyed with
`reviewRunProcessingKey` and synthetic paged readers.

## What is verified offline

1. **Single-pass overlap and repository isolation**
   - A key pre-populated as webhook work (`repo-1` PR #101) is reused by recovery
     and excluded from the measured miss total.
   - A head repeated across consecutive open-head pages (`repo-1` PR #102) is
     admitted once on the first page and reused on the second page without any
     local sweep deduplication shortcut.
   - The same pull number and head SHA in another repository (`repo-2` PR #101)
     produces a distinct processing key and is admitted independently.
   - The reporter exports the exact measured miss total (`3`) for the complete
     sweep and does not alert on a single positive pass.

2. **Scheduled sequence with incomplete evidence reset**
   - Tick 1 (reused-only across overlapping pages): records `missedPullRequests: 0`.
   - Tick 2 (first positive pass with page overlap and cross-repo PR #101): records `3`, no alert.
   - Tick 3 (second consecutive positive pass): records `1`, triggers the first alert.
   - Tick 4 (interrupted listing after committing a partial admission for `repo-1` PR #104):
     records `evidence: 'incomplete'`, omits the miss total, and resets the alert streak.
   - Tick 5 (recovery pass after interruption): reuses the committed partial admission for
     `repo-1` PR #104, admits new work (`repo-2` PR #105), records `1`, and does not alert
     because Tick 4 broke continuity.
   - Tick 6 (second consecutive positive pass after reset): records `1` and triggers the
     second alert.

## Boundaries and remaining work

This test does not add production scheduling, live GitHub inventory readers, or
local deduplication shortcuts. The admission map, paged readers, recorder, and
alert callback are all in-memory test doubles. Production installation discovery,
durable crash-safe workflow enqueue handoff, telemetry export wiring, and alert
routing remain open as described in [open-pr-sweep.md](open-pr-sweep.md) and
[sweep-recovery-admission.md](sweep-recovery-admission.md).
