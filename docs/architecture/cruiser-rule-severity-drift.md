# Dependency-cruiser retained rule severity drift

`compareCruiserRuleSeverityDrift` compares two caller-normalized dependency-cruiser
violation lists. It matches records by exact `(rule, source, target)` identity, so
severity changes on retained edges are separate from added and resolved edges.
Different rules on the same source and target remain distinct. Exact duplicate
records collapse; duplicate identities with different severities make the result
incomparable.

## Comparable input

Each side supplies a report revision reference, rule configuration reference, an
explicit stable `analysisScope`, a completeness flag, and normalized violations.
The scope must be identical on both sides and represent the same analysis coverage
and extraction meaning. Both reports must be complete. Callers must supply
`severityOrder` from lowest to highest because dependency-cruiser configurations
can assign custom severity values; the adapter assumes no built-in ordering.
Unknown severities, incomplete reports, scope mismatch, and conflicting duplicates
withhold every delta claim and return stable `incomparableReasons`.

Report revision and rule configuration references are retained separately for both
sides in every result. On comparable results, `severityChanges` contains only
retained identities whose recorded severity changed. `addedEdges` and
`resolvedEdges` carry the relevant side's recorded severity. All collections are
sorted by rule, source, then target, regardless of report order.

## Bounds and evidence limits

Each report accepts at most 10,000 violations. Severity ordering accepts 1 to 32
unique values. Rule names and severity values are bounded safe tokens; module paths
are safe repository-relative paths up to 512 characters. Invalid shapes, sparse or
oversized arrays, and malformed records throw a fixed diagnostic without echoing
input values.

The adapter returns versioned `static_tool` evidence from decoded offline input. It
does not run dependency-cruiser, validate that a report revision or configuration
reference is authentic, inspect the repository, or establish that the supplied
analysis scope truthfully describes the reports. Callers remain responsible for
those provenance and coverage guarantees.
