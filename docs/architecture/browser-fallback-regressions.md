# Browser fallback regression comparison

`findBrowserFallbackRegressions` compares caller-normalized fallback usage
snapshots across revisions. A caller-assigned usage ID identifies a retained
site, and a path ID identifies an alternative at that site. Only IDs present on
both sides are compared, so unrelated additions and removals do not become
regressions. The caller supplies one exact browser target list and support-table
snapshots for both revisions; repeated target tuples are evaluated once. A
definite regression requires equal table revisions and, when provided, a match
with `expectedTableRevision`.

For each formerly declared path at a retained usage and browser/version pair,
the result preserves the before and after diagnostics, primary feature
diagnostics, and any other alternative that remains supported after the change.
A formerly supported path that is removed or becomes incompatible is a definite
regression while the primary remains unsupported and both snapshots use the
same table revision matching the expected pin. A formerly supported path that
becomes unresolved, or any loss checked across a mismatched table revision, is
reported as uncertain. Improving primary support suppresses fallback-loss
reports for that target because the primary no longer needs the fallback.

The result retains `static_tool` attribution. Inputs use the same normalized
feature identifiers, source locations, targets and table contract as
`checkBrowserFeatureFallbacks`; malformed snapshots and duplicate usage IDs
are rejected. The module does not extract features, resolve browser targets,
fetch or authenticate support data, or verify runtime fallback selection.
Callers remain responsible for stable IDs and trusted source/table binding.
The helper is internal to `@ctr/evidence`; package exports are unchanged.
