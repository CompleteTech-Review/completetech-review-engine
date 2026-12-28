# Offline trial capacity window

`calculateTrialCapacityWindow` is a pure snapshot calculation. The caller supplies
stable customer, product and installation identifiers, a complete, verified history
across installations, a plan cap and usage in the same nonnegative integer units,
and the current instant in safe integer epoch milliseconds. The completeness and
verification flags are caller assertions, not proof; missing, incomplete or
unverified history returns `history_unavailable`, with no eligibility or capacity.
The caller must ensure history covers the customer and product, including removed
installations, and usage covers the trial's whole relevant period.

A matching customer and product consumes eligibility regardless of installation.
No matching trial in complete verified history is `eligible`, but has no capacity
until a trial is actually established. More than one matching trial, a future start,
invalid times, or both cancellation and conversion in one record is rejected for
reconciliation. Other customers and products do not affect the result. Identities
and records must be authoritative; this module does not authenticate them.

A trial runs for exactly 14 elapsed 24-hour days, in the half-open interval starting
at `startedAt`. Cancellation or confirmed conversion takes effect at its supplied
instant. `endsAt` is the earliest of the natural end and any supplied terminal
instant, even when that terminal instant is future. An observed terminal event
sets `cancelled` or `converted`, including when it occurs after natural expiry;
before it occurs, the natural expiry still applies. Conversion is an observation,
not a paid entitlement. An active trial returns cap minus usage clamped at zero;
zero is `exhausted`. All other statuses return zero trial capacity.

This calculation does not create a trial, enforce uniqueness atomically, reserve
capacity, authenticate events, grant access, or contact a billing service. Concurrent
or stale snapshots can overstate eligibility or capacity. Production callers need
an authoritative complete history, atomic uniqueness and usage reservations, and
separate entitlement checks. Display, pricing, deletion and live integration remain
outside this work. The Marketplace and billing dependencies in the issues remain
open; this calculation alone does not establish their acceptance or GitHub rule
conformance.
