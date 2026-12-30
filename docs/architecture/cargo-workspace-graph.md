# Cargo workspace graph adapter

`projectCargoWorkspaceGraph` is an offline ArchGuard adapter that projects
previously decoded `cargo metadata` JSON into the `ImportModule` graph shape
consumed by `compareImportCycles`. It never invokes Cargo, reads the filesystem,
or edits manifests.

## Projection rules

- Packages, workspace members, resolve nodes, and dependency edges are matched by
  exact opaque package ID (`id` / `pkg`), never by display name or parsed URL.
- Renamed dependencies (`deps[].name`) resolve through `deps[].pkg` to the target
  workspace member's validated unambiguous module label (`packages[].name`).
- When `resolve.nodes[].deps` is present, its `pkg` entries are used; otherwise
  `resolve.nodes[].dependencies` is used.
- External crates (packages not listed in `workspace_members`) stay outside the
  workspace graph, so multiple versions of the same external crate name do not
  collide.
- Isolated workspace members (zero intra-workspace edges) are preserved with
  `imports: []`.
- Output modules and each module's deduplicated `imports` list are sorted
  deterministically using code-unit comparison, independent of input order.

## Completeness and bounds

- Absent `resolve` (`undefined` or `null`) is flagged with `resolve_absent`.
- Workspace members missing a node in `resolve.nodes` are flagged with
  `missing_member_node`.
- Workspace member IDs or dependency targets missing from `packages` are flagged
  with `unresolved_package_ref`.
- Callers must require `complete === true` before treating `modules` as a full
  workspace graph so partial metadata cannot appear cycle-free.
- Input is bounded to 1,000 packages, 1,000 workspace members, 1,000 resolve
  nodes, and 10,000 dependency entries. Malformed inputs, sparse arrays,
  duplicate IDs, unsafe module labels, and ambiguous workspace member labels
  throw a fixed `'invalid cargo metadata input'` error without echoing input
  data.
- Extra metadata fields (such as manifest paths, descriptions, or features) are
  never copied into the output.

## Provenance and limits

Results carry only `adapterVersion` and `evidenceCeiling: 'static_tool'`. They
do not prove that Cargo ran, authenticate snapshot sources, or claim that tests
or runtime checks executed. The issue's Tier 0 sandbox execution, pinned tool
versions, and full runtime normalizer integration remain separate work.
