# Offline entitlement admission decision

`decideEntitlementAdmission` evaluates a caller-supplied snapshot for a tenant and
entitlement key at an explicit epoch-millisecond instant. The caller supplies
half-open authoritative intervals whose values are nonnegative safe integer review
unit limits, an already computed version 1 review-unit quote, and nonnegative safe
integer units used in the relevant period. The caller is responsible for ensuring
the snapshot, clock, quote inputs and usage refer to the correct tenant and period.
No catalog prices or plan values are defined here.

The decision validates the quote against the [version 1 formula contract](review-unit-formula.md) and uses
`selectEntitlementAt` for tenant/key isolation and effective dates. Exact remaining
capacity is allowed. Missing or expired intervals return `entitlement_missing`;
insufficient capacity returns `insufficient_capacity`; malformed or ambiguous
inputs return `invalid_data`. These stable codes are suitable for callers to map
to customer-facing explanations. Invalid intervals in the selected tenant/key
scope fail closed, including invalid inactive intervals, as in the core selector.

This is a pure calculation, not an authorization, reservation, debit or concurrency
control. A stale snapshot or simultaneous decisions can overstate available capacity.
Production enforcement requires authoritative reads and an atomic reservation, plus
customer-facing wiring, metering, and processor event handling in separate work.

The core formula implementation is not exported by `@ctr/core`; this module validates
the same contract locally. A future shared public export can remove that duplication.
