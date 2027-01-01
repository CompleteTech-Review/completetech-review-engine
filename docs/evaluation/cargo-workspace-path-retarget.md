# Cargo workspace path retarget detection

`detectCargoWorkspacePathRetargets` is an internal offline ArchGuard adapter in
`packages/evidence/src/cargo-workspace-path-retarget.ts` that detects when a
stable Cargo dependency alias resolves to a different local workspace member
through a changed manifest path between two caller-decoded `cargo metadata`
snapshots. It never invokes Cargo, resolves crates remotely, reads the
filesystem, or mutates input data.

## Comparison rules

- Uses normalized Cargo metadata (`packages`, `workspace_members`, optional
  `workspace_root`, and `resolve.nodes[].deps`) extended with `manifest_path`
  and `dep_kinds` (`kind` and `target`).
- Normalizes manifest paths lexically (`\` to `/`, resolving `.` and `..`) and
  strips a matching `workspace_root` prefix so checkout directory differences
  between revisions do not appear as path changes.
- Uses caller-supplied `memberCorrespondence` mapping version-bearing package
  IDs to stable `memberId` values so renamed consumers and moved members are
  matched consistently across revisions.
- Keys dependency edges by `(fromMemberId, alias, kind, target)` where `alias`
  normalizes hyphens to underscores (`my-dep` and `my_dep` match), missing or
  `null` `kind` defaults to `'normal'`, and missing or `null` `target` defaults
  to `null`.
- Classifies changed-path workspace edges into two separate collections:
  - `retargetedEdges` (`classification: 'retargeted_member'`): same edge key
    resolves to a different `memberId` at a different normalized `manifest_path`,
    even when package name and version remain unchanged.
  - `movedMemberEdges` (`classification: 'matched_directory_move'`): same edge
    key resolves to the same `memberId` at a different normalized `manifest_path`.
- Counts same-path member switches (`samePathMemberSwitchCount`), unchanged
  workspace edges (`unchangedWorkspaceCount`), external dependencies
  (`externalCount`), unmatched base/head edges (`unmatchedBaseCount` /
  `unmatchedHeadCount`), and ambiguous edge targets (`ambiguousEdges`).
- Returns sorted, deduplicated `affectedManifests` containing the base and head
  consumer and target manifests for retargeted edges, and per-record
  `affectedManifests` on both retargeted and moved records.

## Completeness and bounds

- Marks the comparison `inconclusive` with `complete: false`,
  `evidenceLevel: null`, and empty result lists when either snapshot is missing
  `resolve` (`resolve_absent`), omits a workspace member node
  (`missing_member_node`), references an unknown package
  (`unresolved_package_ref`), omits `dep_kinds` or uses legacy
  `dependencies`-only arrays (`missing_dep_kinds`), omits a dependency alias
  (`missing_dep_alias`), omits a workspace member `manifest_path`
  (`missing_manifest_path`), or has missing or conflicting member correspondence
  (`unmapped_member` / `ambiguous_member_correspondence`).
- When inventories and correspondence are complete, an edge key with multiple
  distinct targets on either side is recorded in `ambiguousEdges` with an
  `ambiguous_edge_target` diagnostic without hiding other uniquely resolved
  retargets.
- Enforces bounds of 1,000 packages, 1,000 workspace members, 1,000 resolve
  nodes, 10,000 dependency entries, and 2,000 correspondence entries. Malformed
  inputs, sparse arrays, or strings containing null bytes throw a fixed
  `'invalid cargo workspace path retarget input'` error without echoing input
  data.

## Limits and verification

Results carry `adapterVersion` and `evidenceCeiling: 'static_tool'`
(`evidenceLevel: 'static_tool'` when complete, otherwise `null`). They do not
prove that Cargo executed, authenticate snapshot sources, verify filesystem
contents, or claim runtime or test effects. Public exports in `@ctr/evidence`
remain unchanged. Tier 0 sandbox execution, pinned tool versions, and runtime
normalizer integration from #481 remain separate work.

Run the focused unit test suite with one worker:

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-workspace-path-retarget.test.ts --maxWorkers=1
```
