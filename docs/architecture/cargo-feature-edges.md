# Cargo feature edge comparison

`compareCargoFeatureEdges` is an internal, offline ArchGuard helper that compares
resolved Cargo dependency edges across two caller-supplied `cargo metadata`
observations for matching targets and feature selections. It reuses the
conventions from [`cargo-workspace-graph.ts`](../../packages/evidence/src/cargo-workspace-graph.ts)
and never invokes Cargo, reads the filesystem, or mutates input data.

## Supported input subset

Each observation (`base` and `head`) provides:

- `source`: `'tool' | 'synthetic' | 'model' | 'unknown'`.
- `trusted`: boolean indicating whether the caller attests to observation trust.
- `selection`: `{ target, features, noDefaultFeatures, allFeatures? }`.
  `features` is deduplicated and sorted before comparing selections.
- `metadata`: a bounded subset of `cargo metadata` JSON containing:
  - `packages[]` with opaque `id`, `name`, optional `version`, and optional
    `dependencies[]` (`name`, optional `rename`, optional `kind`, optional
    `optional`, optional `target`).
  - `workspace_members[]` of opaque package IDs.
  - `resolve.nodes[]` with opaque `id`, `deps[]` (`pkg`, optional `name`,
    optional `optional`, and `dep_kinds[]` entries with `kind` and `target`),
    or fallback `dependencies[]` (flagged as `missing_dep_kinds`).

Caller-supplied `correspondence[]` entries map opaque `basePackageId` and/or
`headPackageId` values to a `canonicalId`.

## Comparison rules

- Edge identity is `(fromCanonicalId, toCanonicalId, kind, target)`. Renamed
  imports (`deps[].name`) do not change edge identity when their resolved package
  IDs map to the same `canonicalId`.
- Two versions of the same crate stay distinct as long as their resolved package
  IDs map to distinct `canonicalId` values.
- A version replacement reports the old edge as `removed` and the new edge as
  `added` when the caller keeps their `canonicalId` values distinct.
- Dependency kinds (`normal`, `dev`, `build`) and target expressions (`null` or
  bounded `cfg(...)` / target triple string) are preserved on every edge.
- Edges present in both resolved graphs are classified as `present_in_both`.
- Edges present only in `head` are classified as `newly_enabled_optional` when
  marked `optional: true` (either on the resolved edge or via matching
  `packages[].dependencies[]`), and as `added` otherwise.
- Edges present only in `base` are classified as `removed`.
- Diagnostics and edge records are deduplicated and sorted deterministically by
  code-unit order.

## Completeness, bounds, and diagnostics

- Malformed structures, sparse arrays, duplicate package IDs inside a single
  observation, invalid dependency kinds, and oversized inputs throw a fixed
  `'invalid cargo feature edge input'` error without echoing input data.
- Bounds: 1,000 packages, 1,000 workspace members, 1,000 resolve nodes, 10,000
  resolved edge entries, 1,000 declared dependencies per package, 32
  `dep_kinds` per edge, 2,000 correspondence entries, and 256 features.
- Semantic or trust failures return `status: 'inconclusive'`,
  `evidenceLevel: null`, `edges: []`, and deterministic `diagnostics`:
  - `non_tool_observation`
  - `untrusted_observation`
  - `selection_mismatch` (`target`, `features`, `noDefaultFeatures`, `allFeatures`)
  - `resolve_absent`
  - `missing_member_node`
  - `unresolved_package_ref`
  - `missing_dep_kinds`
  - `ambiguous_correspondence`
  - `unmapped_package_ref`

## Evidence limits

- `evidenceLevel: 'static_tool'` is emitted only when both `base` and `head`
  have `source === 'tool'`, `trusted === true`, matching selections, complete
  graphs with `dep_kinds`, and unambiguous complete correspondence.
- The helper does not authenticate snapshot provenance, execute Cargo, or claim
  that tests, builds, or runtime checks ran. Extra metadata fields (such as
  manifest paths or descriptions) are never copied into output.
- Tier 0 sandbox execution, pinned tool versions, and runtime normalizer
  integration remain separate work.
