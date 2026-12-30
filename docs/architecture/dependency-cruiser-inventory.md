# Dependency-cruiser import inventory

`normalizeDependencyCruiserInventory` projects an already decoded dependency-cruiser
report subset into `ImportModule` records. The adapter does not invoke a CLI, read
the filesystem, resolve imports, or modify report data. Callers provide an explicit
repository file inventory and mark whether extraction completed.

## Input and projection

The adapter accepts a normalized subset with `repositoryFiles`, `modules`, and
`extractionComplete`. Each report module has a repository-relative `source` and a
`dependencies` list. Each dependency is explicitly marked `kind: 'local'` or
`kind: 'external'`; local dependencies carry an exact repository-relative
`resolved` path when resolution succeeded. This subset avoids assuming that every
dependency-cruiser output version or plugin emits identical optional fields.

Every repository file becomes one `ImportModule`, including files with no local
imports. Local resolved targets are included only when they occur in the explicit
repository file inventory. Duplicate local edges are removed and paths are sorted
deterministically. External dependencies are ignored by the local graph and their
metadata is not copied into the result.

## Completeness and bounds

The result is incomplete when extraction was not declared complete, a repository
file has no report module, a local dependency has no resolved path, or a resolved
local target is absent from repository membership. The cycle comparison returns no
cycle claims unless both snapshots are complete. Callers must preserve and check
`complete` and `incompleteReasons`; an empty cycle list for an incomplete result is
not evidence that the graph has no cycles.

Inputs are bounded to 1,000 repository files, 1,000 report modules, and 10,000
dependency entries. Paths are at most 512 characters and must be safe relative
repository paths. Duplicate repository paths, duplicate report modules, malformed
records, and out-of-inventory report modules throw a fixed error without echoing
input data.

## Evidence limits

Results carry `evidenceCeiling: 'static_tool'`. This is a ceiling for a projection
of caller-supplied decoded data; it does not prove dependency-cruiser ran, verify
the repository snapshot, establish that extraction settings covered every file,
or claim runtime behavior, tests, or drills. Tool execution, pinned versions,
normalizer integration, and provenance authentication remain outside this helper.
