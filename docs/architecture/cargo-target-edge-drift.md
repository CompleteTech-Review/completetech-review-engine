# Cargo target edge drift

`detectCargoTargetEdgeDrift` is an internal, offline ArchGuard helper that
identifies retained Cargo dependencies whose target coverage shrinks between two
revisions across an explicit common set of target triples. It reuses
[`compareCargoFeatureEdges`](../../packages/evidence/src/cargo-feature-edges.ts)
for per-target graph validation, provenance checks, and edge comparison, and
never evaluates `cfg(...)` expressions, invokes Cargo, reads the filesystem, or
mutates input data.

## Input assumptions

- `targets`: non-empty bounded list (up to 32) of explicit target triple
  strings. Duplicates are deduplicated and sorted by code-unit order.
- `base` and `head`: arrays of `CargoFeatureEdgeObservation` records, one per
  target triple in `targets`. Each observation carries `source`, `trusted`,
  `selection` (`target`, `features`, `noDefaultFeatures`, `allFeatures?`), and
  a bounded `cargo metadata` snapshot.
- `correspondence`: shared caller-supplied mapping between opaque
  `basePackageId` / `headPackageId` values and `canonicalId` values.
- All observations are assumed to represent comparable normalized `cargo metadata`
  snapshots for the same feature selection across the common target set.

## Grouping and classification rules

- For each target triple, `compareCargoFeatureEdges` validates provenance,
  feature selection parity, graph completeness, and correspondence uniqueness.
- Resolved edges are grouped by `(fromCanonicalId, toCanonicalId, kind)` across
  all target triples, ignoring `deps[].name` aliases and raw `dep_kinds[].target`
  strings.
  - Renamed imports remain unified because grouping uses resolved package IDs
    mapped through `correspondence`.
  - Parallel versions of the same crate remain distinct when mapped to distinct
    `canonicalId` values.
  - Dependency kinds (`normal`, `dev`, `build`) stay separate.
- For each grouped edge:
  - `shrunk`: `lostTargets.length > 0 && headTargets.length > 0` (edge lost on
    one or more targets but retained on at least one other target in `head`).
    Reports exact `baseTargets`, `headTargets`, `retainedTargets`,
    `lostTargets`, and `gainedTargets`.
  - `removed`: `baseTargets.length > 0 && headTargets.length === 0` (edge
    removed across every target in the common set), kept separate from `shrunk`.

## Bounds, diagnostics, and evidence limits

- Malformed structures, sparse arrays, empty target sets, or oversized target
  lists throw the fixed error `'invalid cargo target edge drift input'` without
  echoing input data.
- Invalid or oversized per-observation graphs reuse the validation and bounds
  from `cargo-feature-edges.ts` (`1,000` packages, `10,000` resolved edges,
  `2,000` correspondence entries, `256` features).
- Semantic, provenance, or coverage failures return `status: 'inconclusive'`,
  `evidenceLevel: null`, `shrunk: []`, `removed: []`, and deterministic
  `diagnostics`:
  - `missing_target_snapshot`
  - `duplicate_target_snapshot`
  - `unexpected_target_snapshot`
  - `selection_mismatch` (both within a target pair and across target triples)
  - All diagnostics forwarded from `compareCargoFeatureEdges` with `target`
    attached.
- `evidenceLevel: 'static_tool'` is assigned only when every target triple has
  exactly one `source === 'tool'`, `trusted === true` snapshot on both `base`
  and `head`, feature selections match within and across targets, every graph is
  complete with `dep_kinds`, and correspondence is unambiguous.
- The helper does not evaluate `cfg(...)` expressions, run Cargo, verify
  upstream snapshot authenticity, or claim that builds, tests, or runtime
  checks ran.
- Package exports, execution, UI, and policy remain unchanged.
