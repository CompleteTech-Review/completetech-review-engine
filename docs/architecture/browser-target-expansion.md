# Browser target expansion evidence

`@ctr/evidence` has an internal `findBrowserTargetExpansion` helper for the case
where resolved browser targets change while the normalized source usage inventory
stays fixed. It compares exact `(browser, version)` tuples: a target present after
the change and absent before is checked, while removed targets do not create a
regression. Reordering and repeated tuples do not affect the result.

The caller supplies the complete usage inventory, before and after resolved target
sets, and one pinned compatibility table. The helper passes the newly added targets
and full inventory to `checkBrowserSupport`; it does not resolve Browserslist
queries, download compatibility data, establish table provenance, or change the
existing usage comparator. Source repository, revision, path and line coordinates
come from each usage and are retained in diagnostics.

Input is bounded by `checkBrowserSupport`: at most 1,000 usages, 1,000 targets in
each target set, 1,000 table entries, and 10,000 usage/target diagnostic pairs.
Identifiers and source coordinates must satisfy that validator's normalized input
rules. The inventory must be explicitly marked complete. Duplicate target tuples
are collapsed using exact string values; browser versions are never numerically
coerced.

Definite unsupported records are returned separately from partial support and
unknown results. Missing or conflicting table entries, absent table data and
unknown table statuses stay unknown; they are not treated as incompatibilities.
Results carry the pinned table revision when provided and use `static_tool` as the
evidence ceiling. This helper does not demonstrate that tests, drills, or live
browser checks ran.
