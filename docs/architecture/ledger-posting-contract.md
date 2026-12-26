# Offline ledger posting contract

Main already stores append-only tenant-scoped credit entries and unique entry keys;
the developer mock posts synthetic usage events. Neither path implements general
balanced movements or reconciliation. `createLedgerPosting` constructs two equal
and opposite legs in integer ten-thousandths of a review unit, scoped by tenant
and movement key. `compareLedgerReplay` compares both retained legs with the
requested movement; callers must serialize the comparison and insert.
`reconcileLedgerPostings` flags incomplete, duplicate,
unbalanced or malformed pairs in a supplied complete snapshot. The functions
are pure and do not authorize, persist, schedule, block charges or alert anyone.
Malformed rows with usable tenant and movement keys are reported with their pair;
rows without both keys are reported by zero-based snapshot index. Pair mismatches
are sorted by tenant and key, followed by unkeyed rows in snapshot order.
A complete, consistent snapshot is essential: partial pages cause false flags,
and missing whole movements cannot be detected from entries alone.

This is a reference contract, not a production posting API or a reconciliation
job. The existing credit table has one idempotency key per entry and no shared
movement identity. Integrators must provide tenant-authorized transactional
storage, enforce balance and immutable paired entries, compare the full retained
payload on duplicate movement keys, serialize concurrent attempts, and reconcile
against authoritative usage and balances. A scheduled job must record and surface
mismatches and prevent further charges as required by the specification. Existing
single-entry and usage paths are not changed or asserted balanced. Real database
concurrency, retries, refunds, failure recovery and alert delivery remain unproven.
