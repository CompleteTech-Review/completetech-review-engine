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
