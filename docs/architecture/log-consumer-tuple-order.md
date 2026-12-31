# Structured log consumer tuple order

`compareLogConsumerTupleOrder` checks a declared consumer join against two
caller-normalized producer inventories at two revisions. A join names both
producer IDs, the event name and version, its schema version, and the semantic
component IDs it requires. Producers may use different field names for the same
component. The ordered component array is the producer's composite key order.

The validator reports a change only when the selected required components were
in the same order for both producers before, remain required and present for
both producers after, and the after orders differ. Unselected optional
components do not participate. Optional or absent selected components,
pre-existing order differences, and a different event version do not establish
this regression and produce no finding. A matching reorder on both producers
also remains compatible.

Diagnostics identify each mismatching one-based tuple position, the semantic
component IDs occupying that position, producer field names, and source path,
line, and column. Field values are not an input to this validator and are never
returned. The validator does not inspect payloads, infer join conventions, or
assert provenance; callers supply normalized declarations and completeness.
Its evidence ceiling is `static_tool`. Incomplete top-level inventories return
`inconclusive`.

Input bounds are 1,000 producers, 1,000 events total, 10,000 components total,
1,000 consumers, 10,000 selected component IDs, and 20,000 diagnostics. Paths
are relative, normalized source coordinates with positive one-based line and
column values. Results are sorted by consumer, event, and event version.
