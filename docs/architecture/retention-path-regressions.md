# Retention path regressions

`compareRetentionPathRegressions` compares two caller supplied retention path coverage projections. Each projection is pinned by an exact repository and revision, and the base and head pins must identify the same repository and different revisions. Rows are matched by the exact repository and full asset identity. Duplicate identities or rows whose repository pin matches but revision does not are rejected. Rows from other repositories do not enter the comparison.

A control is reported as lost only when it was `observed` at base, is `missing` at head, and both inventories are complete. Replacement declaration or deletion path IDs remain observed coverage and do not count as loss. Unknown head coverage is reported as indeterminate. An absent asset in the head roster is omitted from results because roster absence does not establish deletion. Each finding preserves the base source coordinate and identifies both revision pins.

Results are deterministically ordered, bounded to 10,000 rows per projection, and carry `model_inferred` evidence. This compares normalized evidence only; it does not choose retention periods, establish that controls execute, or run deletion operations.
