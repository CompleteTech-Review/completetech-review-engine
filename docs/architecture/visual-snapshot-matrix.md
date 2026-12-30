# VisualGuard screenshot collection matrix

`assessVisualSnapshotMatrix` is a private, offline collector for a bounded expected set of story, viewport, theme and browser combinations for one reviewed head. The set must contain 1 to 500 unique combinations. Completed outcomes are matched by all four combination fields and the current head SHA; outcomes for other combinations and stale heads cannot fill a slot.

Each expected combination is reported as passed, failed, skipped, missing, conflict or stale. A missing or skipped slot leaves collection completeness unknown. Conflicting duplicates also make the collection incomplete and contribute no finding evidence. Identical duplicate outcomes are accepted as one result. A failed comparison with an unverified baseline remains marked unverified and does not count as a verified failure. Only verified passed and failed comparisons count as completed variants.

Finding fingerprints are correlated independently of the combination key. A verified failed comparison can reproduce only the supplied fingerprints for that exact expected combination. A verified passing comparison establishes availability but never promotes a finding. The collector passes these normalized correlations to `assessVisualGuardEvidence`, which preserves stronger existing evidence and reports availability, absence or uncertainty.

The module assumes the caller has already authorized the repository and reviewed head, sanitized outcomes, verified CI origin and baseline status, and established that each fingerprint is a trusted finding correlation. It does not process images, contact a visual testing service, ingest live data or expose a public package export. Live ingestion, credentials and publication remain unchanged.
