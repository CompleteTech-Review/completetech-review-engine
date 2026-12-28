# Offline invoice period usage

`invoicePeriodUsage` aggregates a complete, consistent snapshot for one tenant and
billing account in `enterprise_invoice` mode. The caller supplies trusted scope,
records and explicit UTC epoch-millisecond boundaries. Periods are half-open:
start is included and end excluded. Quantities are positive `bigint` integer
ten-thousandths of a review unit, matching the ledger posting contract. The
report has separate committed usage, open reservation and quote totals; closed
reservations do not contribute. Empty periods produce zero totals.

Each record is attributed to the period containing its `occurredAt`: usage time,
reservation creation time or quote creation time respectively. Reservation status
is the status in the supplied snapshot, not a historical as-of-period-end state.
Consequently an open reservation from an earlier period is not included in a later
period, and an old report can change if the reservation later closes. These are
reporting assumptions, not an approved commercial policy. The three totals can
refer to the same work and must not be added together as billable consumption.

Identities are scoped by record kind and ID within the requested tenant and account.
Identical contract-field replays count once. Conflicting records with the same
identity are rejected even outside the period; mixed scope and mode are rejected
rather than filtered. Callers must supply one consistent version of each record,
including reservation status. No partial result or input mutation occurs on failure.

This source-only helper does not authenticate, fetch or verify completeness of
records, reconcile ledger entries, retain snapshots, or connect to a live service.
A trusted integration must authorize the tenant and account, map the authoritative
billing channel and ledger data to this contract, obtain a complete consistent
snapshot, and serialize any concurrent reads and writes as needed. The existing
runtime's `invoice` configuration name is not automatically mapped to this contract's
`enterprise_invoice` channel. Production reporting and the blocked enterprise grants
dependency remain open. The owner must decide period and reservation policy and
commercial terms. No prices, invoices, processors or card entry are implemented.
The existing web shell has no payment flow, but that does not establish a complete
enterprise customer experience.
