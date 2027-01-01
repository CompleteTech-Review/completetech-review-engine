# Ledger hold recovery replay

Run the focused local test with:

```bash
pnpm --filter @ctr/core exec vitest run test/ledger-hold-recovery.test.ts --maxWorkers=1
```

The test drives `collectLedgerMismatch` with deterministic two-page schedules and a
new snapshot ID for each observation. It starts clean, introduces a balanced posting
with a wrong account, receives a stale source snapshot, then interrupts a corrected
source read. Each decision receives the preceding `hold` value. The hold remains set
for the mismatch and both incomplete observations, and clears only after both complete
streams agree. A later duplicate reversal produces a new mismatch and hold.

The movement key is reused by two tenants to exercise tenant-scoped grouping. Ledger
legs cross page boundaries, and the test uses `createLedgerPosting` plus the real
paged collector. This establishes the offline decision behavior for the supplied
pages; it does not exercise payment calls, persistence, automatic correction, live
snapshot provenance, or external alert delivery.
