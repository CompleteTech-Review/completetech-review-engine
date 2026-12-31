# Offline Go profile dependency leakage comparison

`compareGoProfileDependencyLeakage` compares package reachability across
caller-designated Go build profile pairs to identify dependencies newly
reachable in a standard build profile that were previously confined to a
comparison profile. It reuses the `GoImportRevision` and `GoPackageObservation`
types from `go-import-graph.ts` and the `GoBuildProfile` /
`GoProfileObservation` identity model (target OS, architecture, and sorted,
deduplicated build tags) from `go-build-profile-cycles.ts`.

For each explicit `(standard, comparison, entryPackages)` request, a dependency
is reported as leaked only when all three conditions hold:

1. It is reachable from `entryPackages` in the `base` comparison profile.
2. It is absent from the reachable set in the complete `base` standard profile.
3. It is reachable from `entryPackages` in the `head` standard profile.

The comparison profile does not need to remain present in `head`; deleting a
comparison profile after moving its dependency into the standard profile still
reports the leak. Known external dependencies referenced by in-scope packages
are retained as leaf nodes so both internal and external leaked dependencies
are detected. Only `observation.imports` is traversed; test-only import fields
are excluded.

Breadth-first traversal starts from sorted entry packages over sorted adjacency
lists using code-unit comparison, producing deterministic, cycle-safe shortest
witness paths for both the `head` standard build (`witness`) and the `base`
comparison build (`comparisonWitness`).

## Bounds and diagnostics

- At most 64 profiles per revision, 64 comparison pairs, 64 tags of up to 128
  characters per profile, and OS/architecture names up to 64 characters.
- At most 1,000 packages, 10,000 imports, 1,000 entry packages, and 512
  characters per import path.
- Malformed or oversized top-level inputs return `invalid-input` without
  throwing.
- Missing standard or base comparison profiles return `missing-counterpart`
  (`missing-standard-profile` or `missing-comparison-profile`).
- Conflicting duplicate observations, identical normalized profile pairs,
  incomplete/errored inventories, unresolved imports, and missing entry packages
  return `inconclusive` without hiding other valid comparisons.

## Limits

- This internal helper operates only on caller-supplied decoded inventories; it
  does not invoke `go list`, inspect source files, infer build tags, merge
  inventories, or establish tool provenance.
- Results carry the `static_tool` evidence ceiling only. Runtime behavior,
  platform selection, and generated sources remain outside this evidence.
- Live sandbox execution, Tier 0 tool-pack wiring, package exports, and UI
  changes remain unchanged and open for their owners.
