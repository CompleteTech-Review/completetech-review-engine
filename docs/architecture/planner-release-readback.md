# Planner Release field readback

`comparePlannerReleaseReadback` recomputes the expected Release value for every
approved item with `proposeReleaseFieldValues`, the complete milestone
observation, and the complete inventory for the same Project. It checks
observations bound to the exact Project, item, and Release field IDs. Text
values must match exactly; select values are checked by option identity, with
multi-select order ignored.

The result separates verified values, items with no readback, and mismatches.
Missing fields or incomplete milestone and inventory observations fail closed
through the proposal helper. Duplicate item observations and stale field IDs
are rejected. A read option ID that no longer matches the fresh proposal is a
mismatch. Unrelated options in the complete inventory are preserved and do not
affect comparison.

This internal helper returns evidence for receipt preparation. It performs no
repair, authorization decision, remote read, or GraphQL request. The caller
must establish approval and freshness before using its result.
