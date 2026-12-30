# Dependency-cruiser transitive impact

`compareDependencyCruiserTransitiveImpact` connects
`normalizeDependencyCruiserInventory` to `compareArchitectureTransitiveImpact`
for ArchGuard. It stays internal to `@ctr/evidence` and does not invoke
dependency-cruiser, read the filesystem, resolve imports, or modify generic
graph semantics.

## Supported subset

Callers pass:

- `target`: an explicit safe repository-relative module path (up to 512
  characters) that must exist in both snapshots when both inventories are
  complete.
- `base` and `head`: decoded dependency-cruiser report subsets with their own
  `repositoryFiles` inventory, `modules` records, and `extractionComplete` flag.
- `maxDependencies` (optional): an integer output cap between `1` and `1000`
  (default `1000`).

Only `kind: 'local'` dependencies whose `resolved` path is present in that
snapshot's `repositoryFiles` are mapped into the directed graph. External
dependencies are ignored and duplicate local edges are collapsed.

## Completeness, attribution, and bounds

All completeness checks from `normalizeDependencyCruiserInventory` are retained:
`extraction_incomplete`, `missing_report_module`, `unresolved_local_dependency`,
and `local_target_not_in_repository`. If either snapshot is incomplete, the
result sets `complete: false`, exposes `incompleteReasons` for both `base` and
`head`, and returns an empty `dependencies` array with `truncated: false` and
`totalDependencies: 0` so callers do not mistake an incomplete report for a
clean empty affected set.

When both snapshots are complete, a missing or renamed `target` fails closed
with a fixed error (`invalid dependency-cruiser transitive impact input`).
Otherwise, the comparator returns newly introduced `direct` and `indirect`
dependencies sorted by caller module with shortest lexicographically first
chains. Cycles do not repeat modules, the target is excluded from its own
dependents, and removed or pre-existing edges are ignored.

Inputs are bounded by the source adapter and comparator to 1,000 repository
files, 1,000 report modules, and 10,000 dependency entries per snapshot. Output
is bounded by `maxDependencies`; when additional dependencies exist, the result
is sliced to the cap with `truncated: true` and `totalDependencies` preserving
the full count.

## Evidence ceiling and limitations

Results carry `evidenceCeiling: 'static_tool'` along with adapter and comparator
version fields. This helper processes caller-supplied decoded reports only: it
does not run dependency-cruiser, verify pinned tool versions or sandbox
isolation, authenticate provenance, detect renames, or imply runtime tests,
drills, or load tests occurred.
