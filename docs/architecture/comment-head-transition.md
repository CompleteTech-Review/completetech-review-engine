# Comment head transition regression

This document describes the controlled local regression in
[`packages/review/test/comment-head-transition.test.ts`](../../packages/review/test/comment-head-transition.test.ts).

## Scope

The test exercises two successive commit heads on the same synthetic pull request
using:

- `runMockReview` with `reviewEventPolicy: 'comment_only'`
- the real dry-run renderer (`renderDryRunPayload`)
- `MockReviewPublisher` backed by an isolated temporary directory
- `planStaleReviewDismissals` with a trusted fixture inventory

It publishes a first `COMMENT` review bound to the first commit head, advances
the head, publishes a replacement `COMMENT` review bound to the second commit head,
and replays the replacement.

## What is verified

1. **Distinct head-bound review identities:** each head produces a distinct
   `reviewKey` derived from `run:<runId>`, with `review.event === 'COMMENT'`,
   `review.commit_id` equal to its own head SHA, and `writes: []`.
2. **Stable replacement readback:** replaying the replacement (either identically
   or with a revised body) updates only the second head's record and keeps two
   stored records in the temporary directory.
3. **Preservation of prior history:** reading back the first head's record after
   publishing and replaying the replacement returns the original first record
   unchanged.
4. **No dismissal of either comment:** when `planStaleReviewDismissals` receives
   a trusted fixture inventory containing both `COMMENTED` reviews, an older
   recorded app verdict (`APPROVED` on the first head), and a human verdict
   (`CHANGES_REQUESTED` on the first head), only the older recorded app verdict is
   returned. Neither comment and no human verdict is selected.

## Limits

This proves **local publisher behavior only**. It does not prove:

- signed webhook ingress or push-to-publisher wiring on GitHub
- live `COMMENT` supersession or review ordering across concurrent pushes
- live verdict writes, GitHub API permissions, or dismissal execution
- any change to the v1 COMMENT-only policy in
  [ADR 0003](../adr/0003-approve-capability.md)
