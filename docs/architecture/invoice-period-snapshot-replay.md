# Offline invoice period snapshot replay

`reconcileInvoicePeriodSnapshots` is an internal core helper that compares two
complete, caller-supplied `InvoicePeriodInput` snapshots (`before` and `after`) for
the same tenant, billing account and half-open UTC epoch-millisecond period in
`enterprise_invoice` mode. It explains why an earlier `invoicePeriodUsage` report
and a later replay differ — in particular when reservations that were open in the
first snapshot close before the second snapshot is taken.

## Reconciliation rules

Each complete input snapshot is detached once and passed to `invoicePeriodUsage` so
the `before` and `after` totals are derived directly from the existing aggregation
contract. The helper enforces identical `tenantId`, `accountId`, `billingMode`
(`enterprise_invoice`) and `[period.start, period.end)` boundaries across both
snapshots, rejecting mixed scope, mixed periods, invalid inputs, sparse arrays and
conflicting records within either snapshot without mutating inputs or returning
partial results.

Contribution differences are computed strictly within each separate bucket —
`committedUsage` (`kind: 'usage'`), `outstandingReservations`
(`kind: 'reservation'`) and `quotedEstimates` (`kind: 'quote'`) — keyed by the
existing stable record identity `(kind, id)`:

- Identical duplicate records within a snapshot count once, matching
  `invoicePeriodUsage`.
- Conflicting records with the same `(kind, id)` within a single snapshot are
  rejected even when their `occurredAt` timestamps fall outside the period.
- Records with the same `id` across different kinds (for example a `reservation`
  and an independent `usage` record sharing an ID) remain completely separate.
- Each record is attributed by its `occurredAt` against the half-open UTC period
  `[period.start, period.end)`. Open reservations in period contribute their
  `units`; closed reservations and out-of-period records contribute `0n`.
- When an open reservation from the earlier snapshot closes after period end, its
  contribution disappears from `outstandingReservations.removed` with reason
  `reservation_closed`, while any resulting usage occurring at or after
  `period.end` does not enter the earlier period's `committedUsage`.
- Within each bucket, `added`, `removed` and `changed` entries are sorted
  deterministically by `id` using codepoint order (`compareCodepoints`), and every
  unit quantity stays an exact `bigint` (integer ten-thousandths of a review unit)
  with no `number` precision loss beyond `Number.MAX_SAFE_INTEGER`.
- The three buckets are never summed or netted across kinds, and no difference is
  treated as a billable charge, credit, debit or invoice adjustment.

## Offline boundary and open work

This helper is intentionally not exported from the `@ctr/core` entry point and is
not wired into the API, worker or web runtime. It performs no authentication or
authorization, does not fetch or verify snapshot completeness, does not query or
reconcile the database ledger, does not serialize concurrent reads and writes, and
makes no retention, storage or archival decisions for historical snapshots.

No invoice generation, pricing, tax calculation, payment processor calls or
end-user card entry are implemented. Owner approval of enterprise invoice-period
boundaries, reservation carryover/closing policy and commercial terms (`#694`), the
mapping from runtime `invoice` configuration to `enterprise_invoice`, snapshot
retention policy, and the upstream enterprise grants dependency (`#693`) remain
open.
