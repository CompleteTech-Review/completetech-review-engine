# Cargo workspace version split adapter

`detectCargoWorkspaceVersionSplits` is an offline ArchGuard adapter that
compares two previously decoded `cargo metadata` observations for a single
changed workspace member and reports newly introduced version splits of the same
dependency. It reuses `projectCargoWorkspaceGraph` to validate workspace graph
completeness and never invokes Cargo, reads the filesystem, or judges semver
compatibility.

## Detection rules

- Reachability is scoped to `changedMemberId` only, so disjoint versions reached
  solely from other workspace members are ignored.
- Dependencies are grouped by actual package name (`packages[].name`) and
  caller-supplied opaque source identity (`packages[].source`), never by renamed
  edge aliases (`deps[].name`) or parsed URLs. `source: null` represents local
  or path packages and is kept distinct from string source identities.
- Distinct resolved package IDs are retained per version under `packageIds`.
- A split is reported when `head` reaches at least two distinct resolved
  versions of the same `(name, source)` group while `base` reached fewer than
  two. Pre-existing splits (`base` already at two or more versions) are excluded
  and counted in `preExistingSplitCount`.
- Diamond paths to a single resolved version do not trigger a split.
- Cycles and self-loops terminate via BFS with a visited set.
- Adjacency lists are sorted by `(toPackageId, edgeName ?? '')`, so shortest
  paths are deterministic regardless of input array ordering.

## Selection scope, attribution, and completeness

- Both `base` and `head` carry `source` (`tool`, `synthetic`, `model`, or
  `unknown`), `trusted`, and `selection` (`target`, `features`,
  `noDefaultFeatures`, and optional `allFeatures`). Source attribution is
  preserved in the result.
- Non-tool observations, untrusted observations, and selection mismatches (both
  between `base` and `head` and against an optional pinned `expectedSelection`)
  yield `status: 'inconclusive'` and `evidenceLevel: null` with empty `splits`.
- Incomplete workspace resolution (`resolve_absent`, `missing_member_node`,
  `unresolved_package_ref`), unknown `changedMemberId`, member name identity
  changes, and reachable packages missing `version` or `source` likewise yield
  `complete: false`, `status: 'inconclusive'`, and `evidenceLevel: null`.

## Bounds and error handling

- Input bounds match `cargo-workspace-graph` (1,000 packages, 1,000 workspace
  members, 1,000 resolve nodes, 10,000 dependency entries) plus bounded string
  lengths for IDs, names, versions, source identities, targets, and features.
- Output bounds cap results at 200 splits, 50 versions per split, 100 package
  IDs per version, and 200 path hops, setting `truncated: true` when applied.
- Malformed, sparse, or oversized inputs throw a fixed
  `'invalid cargo workspace version split input'` error without echoing input
  values.

## Provenance and limits

Results carry `adapterVersion` and `evidenceCeiling: 'static_tool'` (with
`evidenceLevel: 'static_tool'` only on complete, trusted, like-for-like tool
comparisons). This module is offline and internal; it is not exported from
`@ctr/evidence`, does not run Cargo or Tier 0 sandboxes, and makes no claims
about semver compatibility or runtime verification.
