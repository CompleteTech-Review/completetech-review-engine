# Late comment retry after a head transition

[`packages/review/test/late-comment-retry.test.ts`](../../packages/review/test/late-comment-retry.test.ts)
exercises a dispatched comment whose result becomes uncertain, followed by a
replacement comment on a newer head and delayed observations for the original
write. It uses `runMockReview`, `renderDryRunPayload`, the real retry planner,
`MockReviewPublisher`, and a temporary directory. The test confirms that an
absent original write cannot dispatch after its Retry-After deadline once the
head has moved, and that a late accepted observation returns only the original
write receipt without touching the replacement record. An eligible retry on the
current head dispatches through the same publisher harness. A fresh publisher
reads all records back before the temporary directory is removed.

This is offline evidence for planner decisions and local mock persistence. It
does not exercise GitHub reconciliation, live comment writes, remote ordering,
concurrent publication, or verdict dismissal. Comment-only behavior remains
within [ADR 0003](../adr/0003-approve-capability.md); this test does not change
that decision.
