# Subscription ownership ambiguity

`assessSubscriptionOwnership` is an offline, side-effect-free assessment for one
subscription and one tenant. A trusted caller supplies verified, normalized claims
and an explicit completeness flag for a consistent snapshot covering **all** tenants
and the full relevant history for the requested channel and external subscription ID.
The caller authenticates and authorizes the tenant and must not expose arbitrary
scope queries; this function does not authenticate, verify claims or establish snapshot
completeness. Identifiers are nonempty, already normalized strings with no surrounding
whitespace; comparison is exact and case-sensitive. The channel must identify the
provider and environment sufficiently to avoid mixing separate namespaces. No lifecycle
or historical reassignment is inferred: different assignments in the supplied history
are treated as conflicts until reconciled externally.

Claims sharing channel and subscription ID are compared on tenant, billing account and
payer. Identical assignments are replays; different channels and subscriptions are
separate. When a scoped claim exists, incomplete history or a differing assignment
returns quarantine and a reconciliation requirement. A complete consistent set returns
unambiguous, which is only an ownership observation, not an entitlement grant or charge
recommendation. A missing scoped claim, malformed input or missing completeness flag
returns unavailable. Consumers must fail closed on unavailable. Results contain no
identifiers, claims, counts or other tenant details; the generic conflict indication
itself is sensitive and should only be returned to authorized parties. Malformed claims
anywhere in the supplied snapshot make the assessment unavailable.

This module does not persist or enforce quarantine, perform reconciliation, query a
provider, prevent duplicate charges, grant entitlements, or coordinate concurrent
writers. Integration must establish and maintain snapshot completeness and freshness,
enforce quarantine and block billing and grants atomically, and reconcile with verified
sources before lifting it. The existing verified webhook and persistence dependency is
not yet a working production ingestion service. These operational guarantees and live
provider verification remain open; the offline tests do not establish them.
