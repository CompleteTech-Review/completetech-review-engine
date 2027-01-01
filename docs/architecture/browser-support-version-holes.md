# Interior gaps in browser support

`findBrowserSupportVersionHoles` runs the [offline support checker](browser-support-check.md)
twice, using one list of feature usages and one set of browser families. Each
family supplies a browser name and an ordered `versions` list. The `before` and
`after` snapshots each supply a versioned support table and may specify an
`expectedTableRevision` pin. Only the table changes between checks.

For example, take the declared sequence `old, TP, 10, 2, 2.0, beta`. Suppose all
six versions previously supported a feature. If only `old`, `2` and `beta` still
support it, both endpoints pass. The helper reports two holes, `[TP, 10]` and
`[2.0]`, with `2` as the shared supported neighbor. It compares names exactly,
including case, and never sorts, parses or fills in versions.

## Comparison

Each entry in `newHoles` gives the feature, source repository, revision, path and
line, browser, exact affected versions and the two adjacent supported versions.
Every affected version must change from confirmed support to confirmed lack of
support. Both immediate neighbors must have confirmed support in `after`. An
existing incompatibility next to a new loss prevents the combined span and the
new portion from qualifying. Losses at either end also fall outside this check.
Families and usage occurrences are independent.

`unresolved` retains the snapshot side, source, target, checker status, reason and
canonical flags. Missing targets, tables, revisions or rows, conflicting entries,
explicit unknowns, partial support and any flags cannot establish a loss or
confirm a boundary. This includes flags on an unsupported row. A pin mismatch
makes the affected snapshot unknown. Different answers for the same target and
feature under one revision are conflicting evidence. Identical duplicate rows
agree. Reordering table rows preserves the result. Diagnostics follow usage,
family and version order, with the before side first at each position.

## Bounds and scope

Each browser occurs once and its list must be nonempty with unique versions.
An empty family inventory yields missing-target diagnostics per usage. The
checker limits each comparison to 1,000 usages, 1,000 total targets, 1,000 rows
per table and 10,000 usage-target pairs per snapshot. Its limits of 32 flags per
row, 128 characters per identifier and 512 characters per relative source path
apply. Malformed, sparse or oversized inputs throw `invalid normalized input`.

This helper is internal to `@ctr/evidence`. Provenance includes both validator
versions and both table revisions, with a `static_tool` ceiling. Callers must
authenticate the tables and bind the inventory and order to the reviewed source
and target policy. An empty result cannot establish compatibility. No query
resolution, downloads, browser execution, sandbox integration or UI changes are
involved.
