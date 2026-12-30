# Synthetic review and ledger event replay

[`packages/review/test/retry-ledger-event-replay.test.ts`](../../packages/review/test/retry-ledger-event-replay.test.ts)
composes `planReviewRetry`, `createLedgerPosting`, `compareLedgerReplay` and
`reconcileLedgerPostings` in an offline in-memory harness. The harness supplies
explicit webhook and provider-completion associations to two logical operations;
both tenants intentionally use the same review key and movement key. Retained
receipts and ledger legs are shared across a simulated process replacement,
while dispatch counters and uncertain-write observations are process local.

The delivery schedule covers an ambiguous review dispatch followed by a duplicate
webhook and provider confirmation, an absent write deferred through Retry-After,
then provider completion, and reordered duplicates on the replacement process.
Assertions count actual fake review dispatches and newly created debit legs, check
one receipt and one balanced movement per tenant-scoped operation, and reject a
replay whose requested amount differs from the retained movement.

Run the focused test with:

```bash
pnpm --filter @ctr/review exec vitest run test/retry-ledger-event-replay.test.ts --maxWorkers=1
```

This establishes deterministic helper composition only. It does not exercise real
webhook callbacks, provider or billing policy, persistent storage, concurrent
writers, process crashes during writes, or external payment handling. The in-memory
maps model retained data and do not establish database transaction or CI service
behavior.
