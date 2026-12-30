# Baseline cost evidence group index

`baselineCostEvidenceReport` uses the same group identity as
`groupedReceiptReport`: corpus digest, agent and agent version, preset and preset
version, and model and model version. As validated runs, mappings, and observations
are visited, the report accumulates expected, mapped, and observed case counts for
their group. Exact receipt replays still count once, failed runs contribute no
expected cases, and incomplete cost coverage still leaves cost unmeasured.

The report no longer scans all runs once per group or filters all mappings and
observed case keys again for each group. After grouped receipt validation, cost
coverage and grouping use one pass over runs, mappings, and observations, followed
by one pass over groups: O(R + M + O + G), where R is the number of distinct runs,
M mappings, O observations, and G groups. The existing cost calculator, identity
validation, stable group order, and missing-evidence behavior are unchanged.
