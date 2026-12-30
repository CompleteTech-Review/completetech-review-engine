# Engaged specialists per-item audit

`auditEngagedSpecialistsByItem` is an offline, read-only consistency check. It uses `summarizeSpecialistEngagement` to form the unique global contributor set from specialists who actually asked questions or made recommendations. Repeated questioners count once, recommendation-only contributors count, and inactive invitees do not count. The global contributor count is reported separately from each item's explicitly approved assignment subset.

For every assigned item, the audit reports assigned specialist IDs with no contribution evidence. It independently uses `compareSpecialistsFieldReadback` to report missing and unexpected Project option IDs, preserving pending reads and stale field identity errors. Per-item assignments are never inferred or filled from the global contributor set. Results contain IDs and statuses only; question and recommendation text are not returned.

Discrepancies are advisory. This helper changes no policy, writes no Project values, and makes no approval decision. Callers remain responsible for the provenance and authorization of approved assignments and for the freshness of supplied observations.
