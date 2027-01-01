# Cargo dependencies shared by more workspace members

`compareCargoExclusiveMemberImpact({ base, head })` compares two caller-normalized
Cargo metadata snapshots offline. Each snapshot uses the
[workspace graph](cargo-workspace-graph.md) input shape. The helper calls
`projectCargoWorkspaceGraph` for validation and reads the full resolved edges so
paths can also reach and pass through external packages.

## Which changes count

Only exact package IDs in both `workspace_members` lists count as roots.
A new member can appear along a path from a retained root. Its own dependencies
alone cannot trigger a report. A package never counts as its own dependent,
even through a cycle.

For each exact package ID, the set of roots reaching it in base must be
nonempty and a strict subset of its head roots. Each impact records the head
package ID, name, optional version and optional opaque source (including
`null` for local packages). It lists the original `retainedRoots` and a
witness for each member in `newRoots`.

- `private_to_shared` means exactly one retained root reached the package
  before. For example, a library reachable only from `client` is now also
  reachable from `worker`.
- `shared_expansion` means at least two retained roots already reached it.

Losing any original retained root disqualifies the change, even if the total
grows. A disconnected package reached for the first time has no prior roots.
Replacing one version with a different ID cannot carry the old ID's roots
over to the new one. Same-name packages remain separate.

## Paths and source locations

The helper uses `deps[].pkg` when `deps` is present, otherwise
`dependencies[]`. Aliases never determine identity. Each breadth-first walk
visits a package once per root and snapshot. Witnesses list head package IDs
from root to target in `path` and the corresponding edges in `steps`.
Equal-length paths use the lexicographically first ID sequence. Parallel
edges break ties by alias, file, line and column with absent values first.
All string ordering, including package and root ordering, uses UTF-16 code units.

Callers may supply `deps[].location` with a safe relative `file` of at most
512 characters, a `line` and an optional `column`. Coordinates are integers
from 1 through 1,000,000, following the
[import source location conventions](import-cycle-source-locations.md).
Only supplied locations on selected head edges appear in the witnesses.
The helper never derives file locations from package IDs or manifest paths.

## Completeness and limits

Each snapshot allows 1,000 packages, 1,000 workspace members, 1,000 resolve
nodes and 10,000 dependency entries. IDs allow 1,024 code units, names,
aliases and source strings 512, and versions 128. Malformed, duplicate-ID,
sparse, unsafe or oversized inputs throw the fixed error
`invalid cargo exclusive member impact input`.

Absent resolution, missing member or dependency nodes, unknown package
references or conflicting names, versions or sources for the same ID yield
`status: 'inconclusive'`, `complete: false`, diagnostics and no impacts.
Optional identity fields are compared when supplied on both sides.
A complete comparison can have no impacts.

Across both snapshots, traversal stops at 2,000,000 edge visits
(`traversal_limit_exceeded`). Results allow 10,000 root entries including
retained roots and 100,000 total witness steps (`impact_limit_exceeded`).
Either limit makes the comparison inconclusive and discards all impacts.

This internal ArchGuard helper has a `static_tool` evidence ceiling. Callers
must establish comparable inputs and trustworthy provenance. The helper
does no I/O, never invokes Cargo and does not evaluate feature activation,
target conditions or dependency kinds. It establishes no build, test or
runtime result and makes no blocking decision. Pinned Tier 0 execution and
normalizer integration remain separate work.
