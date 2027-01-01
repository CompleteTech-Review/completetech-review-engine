# Quote before offline mock execution

`executeQuotedOfflineLargePrReview` in `packages/review/src/quote-before-mock-execution.ts`
composes the estimate-enabled aggregate check-run lifecycle (`createAggregateCheckLifecycle`)
with the offline large-PR review path (`executeOfflineLargePrReview`).

## Flow and invariants

1. **Validate and capture once.** Before any asynchronous port call, the helper validates
   the head SHA, automatic line limit, and file counts, then captures frozen copies of the
   snapshot files, a cloned review input, and a frozen copy of any optional full-review
   decision. Later caller mutations during the wait cannot alter the reviewed files,
   counts, head SHA, or decision.
2. **Derive quote and mode from the same snapshot.** `calculateSnapshotReviewUnitsV1`
   computes the review-unit quote from the captured snapshot and caller-supplied
   `presetDepthFactor`. The changed-line count from that same quote feeds
   `selectLargePrReviewMode` with the caller-supplied `maxChangedLinesAuto` and whether
   the captured decision is boolean `true` for the same head SHA.
3. **Queue with the formatted estimate.** `createAggregateCheckLifecycle` creates the
   `queued` aggregate check carrying `presentReviewQuote` output bound to the exact
   `runId` and `headSha`. If the `AbortSignal` is already aborted before entry, no check
   run is created.
4. **Confirm queued estimate.** The injected `confirmQueuedEstimate` port receives a
   frozen request containing `runId`, `headSha`, `checkRunId`, `detailsUrl`, `quote`,
   `maxChangedLinesAuto`, and `reviewMode`. Only strict boolean `true` advances. A
   rejection, `false`, or non-boolean value returns `{ status: 'blocked', reason: 'confirmation_failed' }`
   without transitioning to `in_progress` or running the review.
5. **Recheck current head.** The injected `readCurrentHead` port is called immediately
   before starting work. A thrown error, invalid SHA, or different SHA returns
   `{ status: 'blocked', reason: 'head_changed' }` without starting or running the review.
6. **Cancellation.** If `signal` is aborted before or during confirmation, head recheck, or
   start, the helper returns `{ status: 'blocked', reason: 'cancelled' }` and does not
   execute the review.
7. **Start and execute.** Only after confirmation, matching head recheck, and an unaborted
   signal does the helper transition the aggregate check to `in_progress` and invoke
   `executeOfflineLargePrReview` on the captured snapshot.

## Scope and remaining limits

- All tests use recording in-memory ports (`CheckRunWriter`, confirmation, head reader,
  and review execution seam). No live GitHub API, database, Temporal worker, or model
  provider calls are made.
- Pricing, monetary conversion, preset depth factor approval, real trigger authorization
  and auditing (#358, #359), dashboard quote delivery, and production worker activation
  remain outside this offline slice and require owner/integration decisions. Refs #878.
