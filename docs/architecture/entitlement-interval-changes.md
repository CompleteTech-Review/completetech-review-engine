# Proposing effective dated entitlement intervals

`applyEntitlementPlanChange` is a pure worker helper between a trusted plan change
and the interval rows read by `decideEntitlementAdmission`. The caller supplies a
fictional plan catalog (`planId` and nonnegative safe integer
`reviewUnitAllowance`), the current timeline, one tenant and entitlement key, and
a change explicitly classified as an upgrade, scheduled downgrade or cancellation.
It does not read or persist data, authenticate a change, or determine whether a
change is commercially valid.

Intervals use epoch milliseconds and the half-open `[effectiveFrom, effectiveTo)`
convention. An upgrade adds its catalog allowance at the confirmed instant. A
scheduled downgrade leaves the active allowance in place until its effective
instant, then starts the lower catalog allowance. Cancellation ends the active row
at its effective instant. Existing history and rows for other tenants or keys are
preserved. An identical already-applied transition is an exact replay and returns
equivalent rows.

The helper rejects unknown or duplicate catalog plans, invalid interval values,
overlapping scoped intervals, missing or ambiguous active starting rows, future
rows that conflict with the requested transition, and plan allowances inconsistent
with the declared upgrade/downgrade classification. It will not pick a precedence
when the starting timeline is ambiguous. Catalog choices, real prices, payment
processing, persistence, transactionality, usage storage and authoritative event
verification are outside this helper and remain caller responsibilities.
