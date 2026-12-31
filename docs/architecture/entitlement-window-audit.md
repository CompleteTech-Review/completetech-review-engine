# Offline entitlement window audit

`auditEntitlementWindow` checks a caller supplied set of entitlement intervals for
one tenant and key across a bounded half-open observation window. Its result
contains clipped uncovered spans (`gaps`) and spans with more than one active
interval (`overlaps`), including the active multiplicity. Adjacent spans with the
same classification and multiplicity are combined.

Intervals use the same half-open convention as `selectEntitlementAt`:
`[effectiveFrom, effectiveTo)`, with `null` meaning no end. An interval ending at
the same instant another begins therefore hands off without creating an overlap.
The audit ignores other tenant/key rows and validates all intervals in its
requested scope, including rows outside the observation window. It does not copy
or inspect entitlement values.

This is an offline schedule diagnostic. A gap may be intentional, and an overlap
marks ambiguous coverage; neither result determines whether access should be
granted. Callers remain responsible for the authority and freshness of their
input snapshot.
