# Synthetic developer mock usage ledger

Migration 0062 connects the fixed developer fixture's admitted mock reviews to
`usage_events` (CTR-E14-F01-T01). Admission already checks the operator-bound
fixture grant, active billing account and subscription, disabled authoritative
billing channel, and the fixture limit before creating a one-unit, zero-cost
reservation tied to the tenant and run. The worker verifies that reservation
before execution. Neither this path nor the fixture grants authorize real payment,
external providers, production identity or review-unit pricing.

When a new mock execution receipt commits, a restricted database trigger posts
one `review` event against that exact open reservation in the same transaction.
The event records one **synthetic fixture attempt unit**, zero cost, the terminal
execution status and receipt digest. This unit is a fixture counter, not a price,
invoice, measured token count or a general review-unit formula. All committed
terminal statuses, including failed or timed-out stages, are attempts; no passing
review is inferred from a usage event. Reservations remain open and balances are
not settled or debited. The finite developer grant still exhausts conservatively.

The trigger accepts only the fixed developer tenant, account, mock configuration
(`mock-v1` or `mock-observed-v1`),
run and admission reservation key, and checks the tenant transaction context.
Its security-definer entry point is a receipt trigger with public execution
revoked. The worker gets no general ledger insertion or reservation update
privilege. Existing database guards prohibit usage event updates, deletion and
truncation. The receipt and event share one transaction: posting failure rolls
both back; a committed receipt replays without a second event. On cancellation,
crash or database failure that rolls back the transaction, neither receipt nor
usage event is asserted and retry can execute again. A cancellation outcome that
actually commits is recorded as such. The event key is deterministic per run.

This applies to new receipts for the reserved developer fixture only. Historical
receipts are not backfilled, since an old receipt does not establish this posting
contract. Other mock tenants lack a provisioned reservation contract and continue
without these events. Reconciliation, reservation settlement, refunds, production
quota and cost accounting, and complete #462 acceptance across all mock runs remain
separate work. The migration rollback removes the trigger and function but retains
existing immutable events; stopping admission first avoids mixed-version posting.

## Acceptance evidence for #462

| Criterion                             | State on main                                                             | Proof                                                                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Entries are append-only               | Met. Updates, deletes and truncation are rejected by triggers.            | `ledger-append-only-contract.test.ts` (offline source contract); `ledger-schema.pg.test.ts` and `mock-ledger.test.mjs` (real PostgreSQL, owned fixture or CI only). |
| Mock runs post reservations and usage | Met for the reserved developer fixture only. Open for other mock tenants. | `mock-ledger.test.mjs` (real PostgreSQL); the source contract test checks the fixture-only trigger shape offline.                                                   |

The offline test reads the migration SQL, so it runs without PostgreSQL. It
checks that `usage_events`, `usage_settlements`, `review_unit_quotes` and
`credit_ledger_entries` keep row and truncate guards, and that no later migration
drops or disables them. It checks that the posting trigger fires only from a
committed receipt, returns untouched for any other tenant, requires an open
reservation for the same run and uses a per-run idempotency key. It does not run
the SQL; the PostgreSQL suites do.

Posting for other mock tenants needs a provisioned reservation contract. That
comes from reservation at admission (CTR-E14-F03-T01) and the review-unit formula
(CTR-E14-F02-T01), not from this task. Who may receive reservations and what a
unit costs are owner decisions and are not made here.
