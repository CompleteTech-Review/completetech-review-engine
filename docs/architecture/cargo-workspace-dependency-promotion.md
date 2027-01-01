# Cargo workspace dependency promotion

`detectCargoWorkspaceDependencyPromotions` is an offline, internal ArchGuard
helper that finds resolved Cargo packages moving from exclusively development
paths to reachable normal dependency paths of a retained workspace member across
two previously decoded `cargo metadata` observations. It never invokes Cargo,
reads the filesystem, infers package size or actual build inclusion, or mutates
inputs.

## Promotion rules

- Comparisons require matching `target`, `features`, `noDefaultFeatures`, and
  `allFeatures` selections across `base` and `head` (and `expectedSelection`
  when provided).
- Reachability is evaluated per retained workspace member (present in both
  `base` and `head` `workspace_members`) using exact resolved package IDs
  (`packages[].id` / `deps[].pkg`), never display names. Renamed dependencies
  resolve through `pkg` while preserving `edgeName`. Multiple versions of the
  same crate stay distinct.
- Dependency kinds come from explicit `dep_kinds[].kind` entries on
  `resolve.nodes[].deps`. Per Cargo metadata semantics, `kind: null` denotes
  `'normal'`.
- An edge carrying both `normal` and `dev` kinds already admits a normal path.
- Build-only routes (`build` edges not reachable via `normal` or `dev`) are
  tracked separately in `buildOnly` and never reported as dev-to-normal
  promotions.
- A package is reported in `promotions` when, for a retained member, it is
  reachable via `normal` edges in `head`, not reachable via `normal` edges in
  `base`, and reachable via `normal ∪ dev` edges in `base` (guaranteeing at
  least one `dev`-only edge on the earlier witness path).
- Breadth-first search handles cycles and selects a shortest new normal path in
  `head` and a shortest earlier development witness in `base`, with code-unit
  ordering for deterministic tie-breaking.

## Completeness and bounds

- Absent `resolve`, missing member nodes, unresolved package references (via
  `projectCargoWorkspaceGraph`), missing or empty `dep_kinds`, omitted `kind`
  fields, `dependencies`-only resolve nodes, non-`tool` sources, untrusted
  observations, or selection mismatches make the result `inconclusive` with
  `complete: false`, `evidenceLevel: null`, and empty `promotions`/`buildOnly`.
- Inputs are bounded to 1,000 packages/members/nodes, 10,000 dependency entries,
  32 `dep_kinds` entries per dependency, 200 path steps, and 2,000 promotion or
  build-only records.
- Malformed inputs, sparse arrays, duplicate IDs, and unknown dependency kinds
  throw a fixed `'invalid cargo workspace dependency promotion input'` error
  without echoing input values.

## Provenance and limits

Results are capped at `evidenceCeiling: 'static_tool'` (and `evidenceLevel` is
`null` when inconclusive). This helper only performs structural graph
reachability on caller-supplied metadata:

- It does not infer package size, binary bloat, feature compilation cost, or
  actual build/test inclusion.
- It does not model Cargo's profile- or target-level dev-dependency scoping
  (where transitive dependencies' `dev-dependencies` are not built for a
  downstream crate's tests); in the `base` witness graph, `normal ∪ dev` edges
  are traversed uniformly.
- It does not authenticate snapshot provenance, execute Cargo in a sandbox, or
  change package exports, sandbox wiring, or UI. Live Tier 0 sandbox execution,
  pinned tool versions, and runtime normalizer integration remain separate work.
