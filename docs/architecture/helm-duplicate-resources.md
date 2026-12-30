# Offline Helm duplicate resource detection

`findHelmDuplicateResources` accepts the input of `projectHelmRenderInventory`
and delegates all envelope binding, format checks, document bounds, and schema
report matching to it. Results remain scoped to a single chart identity and a
single render revision; separate render revisions are never combined.

Resources are grouped by their explicit API version, kind, optional namespace,
and name. An omitted namespace is never inferred to be `default` or any other
value, so cluster-scoped or unnamespaced declarations stay distinct from
explicitly namespaced declarations. Each identity appears at most once in
`duplicates`, and each distinct `(templatePath, documentIndex)` pair appears at
most once in that entry's `locations` list. This bounds output to the size of
the projected render inventory (no pairwise combinations) and detects duplicates
both across separate templates and within a single multi-document template.

Validation diagnostics from `projectHelmRenderInventory` (such as
`conflicting-results` and `unmatched-result`) are preserved verbatim in
`validationDiagnostics`. Repeated report rows for the same document are already
deduplicated by the underlying projection and do not create false duplicates.
Duplicate entries and their locations are sorted deterministically so output
order does not depend on input ordering.

When render completeness is `incomplete` or `failed`, the result is marked
`status: 'inconclusive'`, `duplicates` is empty, `diagnostics` contains a fixed
`render-unavailable` entry, and `validationDiagnostics` is still preserved.

Every duplicate entry, diagnostic, and the top-level `evidenceCeiling` is capped
at `static_tool`. This helper operates strictly offline on caller-supplied
normalized data. It does not execute Helm or kubeconform, authenticate chart
identities or revisions, inspect raw manifest bodies, or contact a cluster.
