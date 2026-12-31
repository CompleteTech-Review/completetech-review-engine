# Admitted large PR preview

<!-- ctr-key: CTR-E07-F04-T03 -->

`executeAdmittedLargePrPreview` in `apps/worker/src/admitted-large-pr-preview.ts`
connects the checked capture reader (`readAdmittedSnapshot` from
`admitted-incremental-comparison.ts`) to `executeOfflineLargePrReview` in
`@ctr/review`.

## Behavior

- Reads the canonical admitted snapshot via `readAdmittedSnapshot` independently
  of the between-push eligibility check (`planAdmittedIncrementalComparison`).
  A divergent `mergeBaseSha` or `baseSha` does not block large-PR preview.
- Validates the separately supplied `maxChangedLinesAuto` limit and snapshots
  the optional synthetic full-review decision before awaiting the capture read.
- Derives every filename, addition count, deletion count, and content value from
  the full admitted snapshot before any file selection or generated/vendored
  exclusion. Renamed entries are counted once using their current `filename`;
  deleted lines (including removed files) are included.
- Verifies each file's `changes` total equals `additions + deletions` and that
  counts are nonnegative safe integers.
- Builds the mock review identity (`tenantId`, `repository`, `pullRequestNumber`,
  `headSha`) directly from the verified capture `binding`.
- Above the limit without an approved decision for the exact snapshot head,
  returns an incomplete summary (`requiredReview: 'incomplete'`) with no file
  bodies. Absent content (`null`) is accepted in summary mode and rejected in
  full mode.

## Out of scope

This offline experiment does **not** implement or authorize:

- Command authorization and audited full-review trigger handling (#358, #359).
- Base-policy threshold selection (`max_changed_lines_auto` from trusted
  base-branch policy).
- Quote policy treatment for oversized summaries (open product owner decision
  noted in [large-pr-policy.md](large-pr-policy.md)).
- Workflow scheduling or queue execution.
- Customer publication of summaries or full reviews.

See [large-pr-policy.md](large-pr-policy.md) and
[admitted-incremental-comparison.md](admitted-incremental-comparison.md) for
the surrounding policy and reader contracts. Refs #774.
