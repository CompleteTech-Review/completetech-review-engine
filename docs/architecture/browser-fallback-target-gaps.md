# Browser fallback target gaps

`findBrowserFallbackTargetGaps` projects `checkBrowserFeatureFallbacks` results
per usage and exact browser/version. It joins primary diagnostics and each
fallback path for the same target, so evidence from one browser cannot cover
another. A primary feature with `supported` status or any fully supported
fallback path marks that target covered. If the primary is known unsupported and
every declared fallback is known incompatible, the target is incompatible. All
other uncovered targets are unresolved, including missing rows, partial or
unknown support, and support flags. With no alternatives, a known unsupported
primary is incompatible.

Each result retains the primary source location, primary status, target, and
failed or unresolved fallback path identifiers. Provenance carries the actual
table revision, optional expected revision, revision match, and `static_tool`
evidence ceiling. A revision mismatch makes every target unresolved. Inputs
retain the underlying fallback check's bounds, and output is limited by its
10,000 diagnostic result bound.

This internal projection consumes normalized feature usages, exact targets, and
a caller supplied synthetic or pinned support table. It does not fetch data,
launch browsers, verify table origin, infer usage or fallback selection, or
establish runtime behavior. Sandbox integration and real pinned-data validation
remain unverified; no browser tests, CI runs, or live checks are claimed.
