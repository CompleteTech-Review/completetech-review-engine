# Effective dated entitlement change replay

This scenario exercises `decideEntitlementAdmission` against caller supplied rows
for fictional tenant `fictional-tenant-entitlement-replay`. Each row uses the
repository's half open interval convention. The initial paid style row ends at the
pending downgrade instant, the reduced successor begins at that instant, and a
synthetic upgrade starts a later higher allowance. The final row ends at the
cancellation instant with no successor, following the cancelled fixture pattern.
No customer plan or catalog definition is involved.

The request quote is generated with `calculateSnapshotReviewUnitsV1` from a
synthetic snapshot containing two additions and two deletions at depth factor one.
It costs four review units. Twelve units have already been consumed, which exceeds
the reduced allowance of ten. The same quote and usage are evaluated at one
millisecond before, exactly at, and one millisecond after each transition.

| Transition                              | Before  | At                                   | After                                |
| --------------------------------------- | ------- | ------------------------------------ | ------------------------------------ |
| Pending downgrade, 20 to 10 units       | allowed | refused: used units exceed allowance | refused: used units exceed allowance |
| Synthetic upgrade, 10 to 20 units       | refused | allowed                              | allowed                              |
| Cancellation, 20 units to no active row | allowed | refused: entitlement missing         | refused: entitlement missing         |

The test repeats all nine decisions and compares the supplied rows, quote and
usage with their original values. This demonstrates deterministic replay and no
in-memory mutation or entitlement row creation by the decision function. A
separate check supplies only an unrelated tenant's active row and confirms that it
does not grant capacity to the fictional tenant.

This is local fixture evidence for date selection, allowance changes, cancellation,
tenant isolation and pure repeated evaluation. It does not verify persisted
entitlement writes, authenticated or processor sourced changes, webhook
deduplication, refunds, usage period reconciliation, concurrent reservations,
customer plan definitions, or live enforcement. It also does not establish that a
caller has supplied an authoritative snapshot or correctly scoped usage; those
remain integration responsibilities.
