# Dependency-cruiser boundary comparison

`compareCruiserBoundaries` connects `normalizeDependencyCruiserInventory` to
`compareImportBoundaries`. It accepts decoded `base` and `head`
dependency-cruiser report inputs, each paired with its own normalized
`(rule, source, target)` violation list.

## Input assumptions and flow

Each revision's report is projected into `ImportModule` records exactly once via
`normalizeDependencyCruiserInventory`. Violations are validated as dense,
bounded lists (up to 10,000 entries per revision) with exact case-sensitive
rule identifiers (at most 128 characters matching
`[A-Za-z0-9][A-Za-z0-9_.:-]*`) and safe repository-relative `source` and
`target` paths (at most 512 characters with no empty, `.` or `..` segments).
Extra properties on snapshots, reports, modules, or violations are ignored and
never copied into the result.

The adapter preserves `incompleteReasons` for `base` and `head` separately
(`extraction_incomplete`, `missing_report_module`, `unresolved_local_dependency`,
`local_target_not_in_repository`). When either revision is incomplete, the delta
is withheld (`complete: false`, `violations: []`). An empty `violations` array
on an incomplete result is not evidence that no boundary violations exist.

When both inventories are complete, `compareImportBoundaries` verifies that
every violation has a matching direct import edge `source -> target` in the same
revision, collapses duplicates, marks each unique violation in `head` as `new`
or `persistent` by exact `(rule, source, target)` identity, and sorts the
output deterministically by `rule`, `source`, then `target`. Identical endpoints
flagged under different rules remain distinct.

## Bounds and diagnostics

Report bounds come from `normalizeDependencyCruiserInventory` (1,000 repository
files, 1,000 report modules, and 10,000 dependency entries per revision).
Violation bounds are 10,000 entries per revision. Invalid shapes, sparse arrays,
oversized inputs, unsafe paths, invalid rule names, and violations without a
corresponding direct edge throw fixed diagnostics without echoing untrusted
input.

## Limits

This helper is internal and offline with no shared package export. It returns
`evidenceCeiling: 'static_tool'` and never executes repository configuration,
runs dependency-cruiser, accesses the filesystem, or verifies provenance.
Sandbox execution, pinned tool versions, CI ingestion, and provenance
verification remain outside this module.
