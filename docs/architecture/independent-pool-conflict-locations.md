# Independent pool conflict locations

`diagnoseIndependentPoolConflictLocations` provides bounded offline locations for
the two conflicts rejected by `validateIndependentPools`: a canonical model identity
used in different voting tiers, or a shared provider in an explicitly constrained
vendor pair.

Each location uses zero-based `tierIndex` and `memberIndex` positions in the supplied
pool and member arrays. Provider locations also include the zero-based `vendorPairIndex`.
Diagnostics contain no model identity, provider fingerprint, or validator error text.
At most 20 examples are returned; `omitted` counts additional detected locations.
The scan streams through members and pairs and does not build the Cartesian product.

The function copies pool members and vendor pairs before validation. The existing
validator remains authoritative: it first checks the copy, then any positional
conflicts are reported only if a second validation pass succeeds after those
conflicting fields are replaced in the private copy. Invalid shapes, malformed
members, and unresolved vendor pair tiers produce `validationError` with no invented
conflict locations. A valid inventory returns an empty conflict list.

This is offline diagnostic output only. It does not alter API responses, workflow
activation, registry resolution, or authorization behavior.
