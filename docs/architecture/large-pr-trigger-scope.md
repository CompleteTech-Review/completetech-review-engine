# Large PR trigger scope

`executeScopedOfflineLargePrReview` wraps the existing offline large PR executor
with tenant, repository, pull request, and head binding. The admitted snapshot
scope must exactly match the review input or the call fails before mock review
execution. Sharing a commit does not make two pull requests interchangeable.

For an oversized snapshot, full review runs only when an independently supplied
trigger observation has `authorized: true` and exactly matches all four scope
fields, including the current head. Missing, unauthorized, cross-tenant,
cross-repository, cross-PR, or stale-head observations leave the existing
summary-only result in place, with `requiredReview: incomplete`. At or below
the configured threshold, the existing mock pipeline runs without a trigger.

The tests exercise the existing mock pipeline with synthetic offline inputs.
They establish local scope matching and decision forwarding only. This module
does not fetch or admit snapshots, authorize or audit real trigger events, check
live GitHub permissions, publish reviews, or establish production integration.
Those behaviors remain open for their integration owners.
