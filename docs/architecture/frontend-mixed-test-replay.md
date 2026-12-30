# FrontendForge mixed test replay

This offline exercise sends one decoded Jest JSON report through
`normalizeFrontendJestReport` and one synthetic XML report through
`normalizeJunit`, then gives both to `evaluateFrontendCi` as a complete snapshot.
Explicit associations carry a report ID and case index, so identical names and
indexes in different reports stay independent. In the fixture, the Jest case fails
while the JUnit case at the same index passes; only the explicitly linked Jest
failure promotes its finding. The linked passing case leaves its finding unchanged,
and stronger existing evidence remains intact.

The exercise also covers a skipped case, stale head scope, duplicate report IDs,
reversed report order, and an empty complete snapshot. Card and summary text both
state when no CI evidence is available. It does not perform ingestion, execute tests,
authenticate a source, or authorize finding-to-test relationships; these values are
synthetic inputs to an offline projection.
