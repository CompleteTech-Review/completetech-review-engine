# Cargo target kind promotion

`detectCargoTargetKindPromotion` is an internal, offline ArchGuard helper that
finds target-specific Cargo `build` or `dev` dependencies that become `normal`
dependencies on only a subset of previously observed target triples. It reuses
[`compareCargoFeatureEdges`](../../packages/evidence/src/cargo-feature-edges.ts)
for per-target graph validation, provenance checks, and edge comparison, and
never evaluates `cfg(...)` expressions, invokes Cargo, reads the filesystem, or
mutates input data.

## Input assumptions and limits

- `targets`: non-empty dense array of up to `32` explicit target triple strings
  (each non-empty, up to `256` characters). Duplicates are deduplicated and
  sorted by code-unit order.
- `base` and `head`: dense arrays of up to `32` `CargoFeatureEdgeObservation`
  records, one per target triple in `targets`. Each observation carries
  `source`, `trusted`, `selection` (`target`, `features`, `noDefaultFeatures`,
  `allFeatures?`), and a bounded `cargo metadata` snapshot.
- `correspondence`: shared caller-supplied mapping between opaque
  `basePackageId` / `headPackageId` values and `canonicalId` values.
- Per-observation bounds are inherited directly from `cargo-feature-edges.ts`:
  - `1,000` packages and `1,000` workspace members
  - `10,000` resolved edges
  - `2,000` correspondence entries
  - `256` features (each up to `128` characters)
  - `1,000` declared dependencies per package
  - `32` `dep_kinds` entries per resolved dependency
  - `1,024`-character package IDs and `256`-character canonical IDs/targets
- Output bound: at most `1,000` promoted canonical edge records. If more than
  `1,000` edges qualify, the helper returns `status: 'inconclusive'`,
  `evidenceLevel: null`, `promoted: []`, and
  `diagnostics: [{ code: 'output_limit_exceeded' }]`.

## Grouping and promotion rules

- For each target triple, `compareCargoFeatureEdges` validates source
  provenance, feature selection parity, graph completeness, and correspondence
  uniqueness.
- Retained edges are grouped by canonical `(from, to)` pair across targets,
  ignoring `deps[].name` aliases and raw `dep_kinds[].target` strings:
  - Renamed import aliases remain unified because grouping uses resolved package
    IDs mapped through `correspondence`.
  - Version bumps mapped to the same `canonicalId` are unified; parallel
    versions of the same crate mapped to distinct `canonicalId` values remain
    separate.
- For each canonical `(from, to)` edge and target `t`, the helper compares the
  `baseKinds` and `headKinds` sets:
  - `affectedTargets`: previously observed as `build` or `dev` only (no
    `normal` in `base`), and `normal` is present in `head`.
  - `unchangedTargets`: previously observed as `build` or `dev` only, and still
    only `build` and/or `dev` in `head`.
  - `removedTargets`: previously observed as `build` or `dev` only, and absent
    in `head`.
  - `alreadyNormalTargets`: `normal` was already present in `base` (for example
    alongside `dev` or `build`).
- An edge is reported in `promoted` only when it promotes on a strict subset of
  its previously observed non-normal targets:
  `affectedTargets.length > 0 && affectedTargets.length < (affectedTargets.length + unchangedTargets.length + removedTargets.length)`.
  - Genuinely new `normal` edges (absent in `base`) are excluded.
  - Edges already `normal` alongside `dev` or `build` in `base` are excluded.
  - Promotions that occur on every previously observed non-normal target are
    excluded.

## Diagnostics and evidence limits

- Malformed structures, sparse arrays, empty target sets, or oversized target
  lists throw the fixed error `'invalid cargo target kind promotion input'`
  without echoing input data.
- Semantic, provenance, or coverage failures return `status: 'inconclusive'`,
  `evidenceLevel: null`, `promoted: []`, and deduplicated, deterministically
  sorted `diagnostics`:
  - `missing_target_snapshot`
  - `duplicate_target_snapshot`
  - `unexpected_target_snapshot`
  - `selection_mismatch` (within a target pair and across target triples)
  - `output_limit_exceeded`
  - All diagnostics forwarded from `compareCargoFeatureEdges` with `target`
    attached (`non_tool_observation`, `untrusted_observation`, `resolve_absent`,
    `missing_member_node`, `unresolved_package_ref`, `missing_dep_kinds`,
    `ambiguous_correspondence`, `unmapped_package_ref`).
- `evidenceCeiling` is always `'static_tool'`. `evidenceLevel: 'static_tool'` is
  emitted only when every target has exactly one `source === 'tool'`,
  `trusted === true` snapshot on both `base` and `head`, feature selections
  match within and across targets, every graph is complete with `dep_kinds`,
  correspondence is unambiguous, and the output bound is not exceeded.
- Synthetic, model, unknown, and untrusted observations are never promoted.
- The helper does not evaluate `cfg(...)` expressions, invoke Cargo, verify
  upstream snapshot authenticity, or make runtime/build/test claims.
- Package exports, execution, UI, and policy remain unchanged.
