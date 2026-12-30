# Offline refund movement replay

`calculateRefundMovementReplay` computes a tenant scoped reversal for one
explicit refund identity and positive integer review units. It requires a
verified request, a complete prior reversal snapshot, and both the original
movement and its exact retained ledger pair. The reversal swaps the original
debit and credit accounts and uses `createLedgerPosting` to produce balanced
legs. Prior refunds against the same tenant and original movement are counted
once by refund identity, so multiple partial refunds cannot exceed the original
posted units.

An existing identical refund identity and amount replays successfully even if
the delivery has a new transport ID. Reusing the refund identity with another
amount or original movement, or reusing a transport identity for another claim,
returns a conflict. If the original movement has not arrived, the result is
deferred for later replay. Another tenant's movement or reversal history cannot
authorize or consume this tenant's reversal capacity.

The function does not mutate independently supplied entitlement intervals. A
refund changes ledger movement only; entitlement changes require a separate
verified plan change. This offline calculation makes no monetary conversion,
payment request, processor sandbox, webhook verification, or live storage claim.

Production storage must atomically verify tenant scope and the original posting,
lock or otherwise serialize the original movement's reversal balance, compare
the full retained refund identity payload, and insert the reversal pair plus its
deduplication identity in one transaction. The supplied history must be a
complete authoritative snapshot under that same serialization boundary. Without
those guarantees, concurrent partial refunds can each pass the pure calculation.
