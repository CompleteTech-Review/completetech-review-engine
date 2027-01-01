# Queue redrive residence window

`@ctr/evidence` provides an internal, offline helper
`assessQueueRedriveResidenceWindow` in
`packages/evidence/src/queue-redrive-residence-window.ts` for checking whether
an explicit dead-letter retention policy leaves the declared minimum
investigation window after maximum source residence.

## Evaluation contract

- Input consists of bounded `base` and `head` snapshots (up to 1,000
  source-to-destination queue pairs each) with caller-supplied source
  attribution (`repository`, `revision`, `path`, `line`). Duplicate
  `(sourceQueue.queueId, destinationQueue.queueId)` pairs within a snapshot are
  rejected.
- Each pair states its explicit destination clock policy:
  - `original-enqueue`: retention is measured from original enqueue, so
    `remainingAfterTransfer = deadLetterRetention - maxSourceResidence`. Values
    below `0` set `expiredBeforeTransfer: true`.
  - `destination-enqueue`: retention starts from a fresh destination clock, so
    `remainingAfterTransfer = deadLetterRetention` and
    `expiredBeforeTransfer` is `false`.
  - `ambiguous`, `unspecified`, or omitted policies produce `inconclusive`
    (`ambiguous-timestamp-policy`) without guessing broker defaults.
- All durations (`ns`, `us`, `ms`, `s`, `m`, `h`, `d`) are normalized to exact
  `BigInt` nanoseconds and serialized as decimal strings to avoid floating-point
  rounding or `Number.MAX_SAFE_INTEGER` overflow on long retention windows.
- Comparing `remainingAfterTransfer` against `minInvestigationWindow` yields:
  - `meets-window` when `remainingAfterTransfer >= minInvestigationWindow`
    (including exact boundary with zero required window and zero remaining
    time).
  - `unmet` otherwise, with exact `shortfallNs`.
- Comparing `head` pairs against `base` pairs identifies **only newly unmet**
  windows in `newlyUnmet`:
  - Pairs already `unmet` in `base` are marked `unchanged-failure`.
  - Pairs transitioning from `inconclusive` in `base` to `unmet` in `head` are
    marked `unmet-from-inconclusive`.
  - Pairs absent from `base` whose `sourceQueue.queueId` previously targeted a
    different destination queue record `retargetedFrom` and report `newly-unmet`
    when unmet.
- Missing, negative, or non-integer duration values produce `inconclusive`
  (`incomplete-policy`). Malformed structural inputs throw
  `invalid normalized input`. Caller inputs are not mutated, location objects
  are copied, and results are sorted deterministically.

## Limits and non-claims

- Every result carries `evidenceLevel: 'model_inferred'`.
- Drain rates, queue capacity, broker defaults, live queue inspection, and
  execution are intentionally excluded.
- The module is standalone and internal; it is not added to package exports,
  external tools, or publication workflows.
