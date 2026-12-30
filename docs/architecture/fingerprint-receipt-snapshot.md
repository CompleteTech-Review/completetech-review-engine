# Fingerprint receipt snapshots

`projectPostedFingerprintHistory` captures the complete batch scope once and copies
each observation by array index into local primitive fields before validating it.
This prevents a changing caller object from supplying one value for validation and a
different value for conflict comparison or projection. Sparse arrays are invalid, and
the projection does not rely on a caller-provided array iterator. Identical duplicate
receipt IDs collapse; differing observations for an ID block projection.

Only confirmed inline fingerprints enter history. Summary placements, planned posts,
and definitive failures add no fingerprints. An ambiguous observation blocks the
whole projection. Repository comparison remains case-insensitive, while accepted
nonblank scope and fingerprint values are preserved exactly.

This is an offline pure helper. Snapshotting does not authorize a receipt source,
authenticate receipts, establish batch completeness, persist history, reconcile a live
publication, or publish comments. The caller must provide an authorized, complete
batch before passing projected history to the planner. The existing planner remains
opt-in, and its proposed `postedOnSuccess` list is not proof that publication occurred.
