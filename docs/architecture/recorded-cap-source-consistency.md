# Recorded cap source consistency

The inline noise budget audit validates one recording through replay and reports
per-case publication values. Before either operation, it validates the complete
recording with the database document validation convention and snapshots it as
plain structured data. Replay and audit rows use that same snapshot. This keeps
caps and partitions tied to the publication whose replay was validated, even if
the caller supplied an array with an overridden method or later changes its
source objects.

Malformed recording data, duplicate case IDs, or replay and partition mismatches
reject the whole audit. No partial metrics are returned. Case rows follow corpus
order, while totals sum the validated rows. A zero cap remains a valid budget
and is reported with `zero_budget`; positive budgets retain the existing
`no_findings` and `findings` statuses.

This change only affects offline recording validation and audit reporting. It
does not change scoring, persisted recording formats, or live providers.
