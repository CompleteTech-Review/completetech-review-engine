# Cargo renamed edge targets adapter

`compareCargoRenamedEdgeTargets` is an offline ArchGuard adapter that detects
when a retained Cargo dependency alias resolves to a different workspace package
between two caller-decoded `cargo metadata` snapshots. It never invokes Cargo,
accesses registries, reads the filesystem, or infers runtime effects.

## Comparison rules

- Follows the `cargo-workspace-graph` metadata model (`packages`,
  `workspace_members`, and `resolve.nodes[].deps`) extended with
  `dep_kinds` (`kind` and `target`) from `cargo-feature-edges`.
- Uses caller-supplied `memberIdentities` mapping version-bearing package IDs to
  stable `memberId` values so ordinary version bumps do not appear as renamed
  targets.
- Keys dependency edges by `(fromMemberId, alias, kind, target)` where `alias`
  normalizes hyphens to underscores (`my-dep` and `my_dep` match), missing or
  `null` `kind` defaults to `'normal'`, and missing or `null` `target` defaults
  to `null`.
- Reports `oldTargetMemberId` and `newTargetMemberId` in `renamedEdges` only
  when both base and head resolve uniquely to workspace members and their stable
  member identities differ.
- Separates ordinary version bumps (`versionBumpedWorkspaceCount`), changed
  target filters or dependency kinds (`unmatchedBaseCount` /
  `unmatchedHeadCount`), external dependencies (`externalCount`), and
  ambiguous targets (`ambiguousEdges` and `ambiguous_edge_target` diagnostic).
  Version changes are counted only when both package versions are supplied and
  differ; changed package IDs alone are not evidence of a version change.
- Sorts all output collections and candidate lists using code-unit comparison
  so shuffled inputs produce identical results.

## Completeness and bounds

- Marks the comparison `inconclusive` with `complete: false`,
  `evidenceLevel: null`, and empty `renamedEdges` when either snapshot is
  missing `resolve` (`resolve_absent`), omits a workspace member node
  (`missing_member_node`), references an unknown package
  (`unresolved_package_ref`), omits `dep_kinds` or uses legacy
  `dependencies`-only arrays (`missing_dep_kinds`), omits a dependency alias
  (`missing_dep_alias`), or has missing/conflicting member identities
  (`unmapped_member` / `ambiguous_member_identity`).
- When inventories are complete, an edge key with multiple distinct targets on
  either side is excluded from `renamedEdges` and recorded in `ambiguousEdges`
  (with an empty candidate list when the key is absent on the other side)
  without hiding other uniquely resolved renames.
- Enforces bounds of 1,000 packages, 1,000 workspace members, 1,000 resolve
  nodes, 10,000 dependency entries, and 2,000 member identity entries. Each
  dependency consumes at least one entry; multiple dependency kinds consume one
  entry each.
  Malformed inputs or sparse arrays throw a fixed
  `'invalid cargo renamed edge input'` error without echoing input data.

## Provenance and limits

Results carry `adapterVersion` and `evidenceCeiling: 'static_tool'`
(`evidenceLevel: 'static_tool'` when complete, otherwise `null`). They do not
prove that Cargo executed, authenticate snapshot sources, or claim runtime or
test effects. Public exports in `@ctr/evidence` remain unchanged. Tier 0
sandbox execution, pinned tool versions, and runtime normalizer integration
from #481 remain separate work.
