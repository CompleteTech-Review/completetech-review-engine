# Sequential review body revision replay

`packages/review/test/retry-sequential-body-revisions.test.ts` drives the pure
`planReviewRetry` decision over a local transcript with one review key, three distinct
persisted write keys, and one existing remote review ID. The original write completes,
the first deliberate edit is accepted, and a second deliberate edit is considered
against that same review. Reusing the first edit's accepted observation or completed
receipt for the second write fails its per-write binding; a completed observation with
matching outer keys but a nested receipt from the original write also fails. These
rejections return no dispatch plan.

For the second edit, uncertainty defers. Confirmed absence defers before the supplied
Retry-After deadline, then permits an update at the deadline with the second edit's key
and the existing review ID. Acceptance yields a receipt that is returned unchanged on
completed replay. A parallel authority case withdraws permission before the deadline
eligible attempt and fails closed.

Run the focused local replay from the repository root:

```bash
. ~/tools/env
pnpm --filter @ctr/review exec vitest run test/retry-sequential-body-revisions.test.ts --maxWorkers=1
```

This replay uses synthetic observations and receipts plus an injected clock. It
establishes planner decisions, key and receipt binding, and the planner's no-dispatch
results for rejected or deferred inputs. It does not test a GitHub client, durable
receipt persistence, concurrent writers, whether reconciliation facts are truthful,
or live authorization changes. The caller remains responsible for obtaining those
facts and enforcing serialization and write behavior.
