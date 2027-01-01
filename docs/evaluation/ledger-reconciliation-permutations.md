# Paged ledger reconciliation permutations

`packages/core/test/ledger-reconciliation-permutations.test.ts` verifies `createLedgerPosting`, `compareLedgerReplay`, and `collectLedgerMismatch` together against a small independent accounting oracle.

## Setup

Three synthetic movements are constructed for one tenant (`tenant-eval`) and one snapshot (`snapshot-eval-1`):

- `mv-alpha`: `customer-a` -> `reserve`, `500n`
- `mv-beta`: `customer-b` -> `reserve`, `500n` (equal amount under a distinct key and debit account)
- `mv-gamma`: `reserve` -> `customer-a`, `250n` (reverse-direction movement)

The independent oracle checks raw leg arrays directly without calling `reconcileLedgerPostings` or `assessLedgerMismatch`. It verifies tenant scoping, non-empty keys/accounts, non-zero `bigint` amounts, exactly two opposite-signed balanced legs per key on distinct accounts, and exact multiset equality of `(tenantId, key, account, units)` between ledger and source.

## What the replay proves

- **Bounded permutation and page-split parity:** 6 source permutations x 6 ledger permutations x 4 page splits (144 cases), including debit/credit legs split across page boundaries and interleaved movement keys, all match the independent oracle with `clean`, `hold: false`, `alert: null`.
- **Exact retry idempotency:** Replaying an exact movement (including reversed leg order) passes `compareLedgerReplay` and retains a single pair; conflicting retries (changed amount or account) are rejected without overwriting the retained pair, and missing legs fail replay comparison. The deduplicated ledger reconciles cleanly across permuted pages.
- **Missing legs and changed amounts:** Missing debit or credit legs, a changed single leg amount, a changed balanced pair amount, and a missing source leg cannot reconcile and produce `hold: true` matching the oracle (`ledger_mismatch` for ledger defects, `ledger_unavailable` for an unbalanced source).
- **Balanced but incorrectly paired transfer:** Swapping `customer-a` and `customer-b` between equal-amount movements `mv-alpha` and `mv-beta` leaves every key balanced and every per-account net balance identical to the source, yet `collectLedgerMismatch` detects the mispairing as `ledger_mismatch` with `hold: true` (both with `previousHold: false` and `previousHold: true`).
- **Interrupted source read and hold semantics:** A thrown or missing second source page returns `unavailable`, `hold: true`, and sanitized `ledger_unavailable` without leaking fixture identifiers, keeps the hold while subsequent reads remain interrupted, and releases the hold only after a complete matching source snapshot.
- **Reproducible failing case:** Each test case carries a JSON-serializable descriptor (`id`, `sourcePermutation`, `ledgerPermutation`, `sourcePageSizes`, `ledgerPageSizes`, `mutation`), and the suite asserts deterministic repeated results for a concrete failing case (`repro-changed-amount-001`, `mv-beta-credit-units-500-to-501`).

## Focused command

```bash
pnpm --filter @ctr/core exec vitest run test/ledger-reconciliation-permutations.test.ts --maxWorkers=1
```

## Limits

This is offline synthetic evidence over injected in-memory page readers. It does not exercise a payment processor, database schema, live snapshot isolation, tenant authorization, persistent hold enforcement, alert delivery, or any new accounting policy.
