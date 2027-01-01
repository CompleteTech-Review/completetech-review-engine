# Receipt history scope partitions

`receipt-history-scope-partitions.test.ts` projects two complete synthetic receipt
batches that reuse the same local receipt ID and fingerprint text under different
tenants, repositories, and pull requests. One confirmed inline placement enters its
scope's history; the confirmed summary placement in the other scope does not. The
test sends each projection through the real offline publisher planner on a second
head, checks exact inline candidates and `postedOnSuccess` values in both planning
orders, and verifies that cross-feeding either projection is rejected. A blocked
ambiguous batch is followed by a valid unrelated batch, with both inputs checked for
preservation.

Run this replay locally with:

```bash
pnpm --filter @ctr/review exec vitest run test/receipt-history-scope-partitions.test.ts --maxWorkers=1
```

This is evidence for deterministic local projection and planning behavior only. It
does not authenticate receipt sources, establish real batch completeness, exercise
storage or GitHub posting, or show how concurrent publishers are serialized. The
caller still authorizes the batch and owns durable history and posting coordination.
