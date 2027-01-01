# Push comment and bound history replay

This document describes the controlled local regression in
[`packages/review/test/push-comment-history-replay.test.ts`](../../packages/review/test/push-comment-history-replay.test.ts).

## Scope

The test joins the existing local `COMMENT` publication fixture to the bound
result history reader across a simulated push on one pull request:

- `runMockReview` with `reviewEventPolicy: 'comment_only'`
- `renderDryRunPayload` for dry-run review payloads (`dryRun: true`, `writes: []`)
- `MockReviewPublisher` backed by an isolated temporary directory
- `readBoundResultHistory` with a tenant, repository, and pull-request binding
- `planStaleReviewDismissals` with a trusted fixture inventory

## What is verified

1. **Blocking first head:** publishes a `COMMENT` review bound to the first
   commit head and reads a complete history snapshot where both required agents
   are current (`stale: false`) and the conclusion is `blocking`.
2. **Incomplete replacement head:** advances the head, confirms a reader expecting
   the first head returns `unavailable` (`changed_head`), publishes a distinct
   replacement `COMMENT` review bound to the second head, and reads history with
   only one required agent finished. Earlier first-head results remain visible and
   marked `stale: true`, and the conclusion is `incomplete` rather than reusing
   either the stale blocker or stale clean result.
3. **Completed replacement head:** adds the remaining required agent result for
   the second head and confirms the conclusion changes to `non_blocking` only
   with current evidence. Both stored dry-run artifacts remain inspectable.
4. **Delayed duplicate replay and late stale result:** replays the first head's
   publication through a fresh `MockReviewPublisher` instance and appends a late
   `blocking` result for the first head. No third stored review file is created,
   both stored artifacts match their original records, the late result is marked
   `stale: true`, and the current conclusion stays `non_blocking`.
5. **Stale selection inventory exclusions:** supplies both `COMMENTED` reviews,
   a stale app verdict (`CHANGES_REQUESTED`), a human verdict
   (`CHANGES_REQUESTED`), and another app's verdict (`APPROVED`)—with all IDs
   present in `publishedReviewIds`—and confirms only the stale app verdict is
   selected. Neither comment, no human review, and no other app's review is
   selected. Repeating the call is stable, and marking the verdict `DISMISSED`
   yields an empty selection.
6. **Fail-closed history reads:** partial inventory (`partial_inventory`),
   binding mismatch (`scope_mismatch`), and a head change during the asynchronous
   read (`changed_head`) all return `unavailable` without altering stored
   dry-run review files.

## Limits

This proves **local offline fixture behavior only**. It does not prove:

- real GitHub webhook ingestion, signature verification, or push-to-publisher
  wiring
- live GitHub API writes, review ordering, comment supersession, or dismissal
  execution
- durable persistence, concurrency control across multiple writers, or tenant
  authentication and authorization (the caller supplies pre-authorized bindings
  and trusted fixture readers)
- any change to the v1 `COMMENT`-only policy in
  [ADR 0003](../adr/0003-approve-capability.md)
