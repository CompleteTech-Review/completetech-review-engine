# Cargo target feature divergence

`detectCargoTargetFeatureDivergence` is an internal, offline ArchGuard helper
that identifies retained Cargo dependencies whose activated feature sets diverge
across pairs of target triples between two revisions. It reuses
[`compareCargoFeatureEdges`](../../packages/evidence/src/cargo-feature-edges.ts)
for per-target validation, provenance checks, and edge comparison, and follows
the same cross-target selection and snapshot rules as
[`cargo-target-edge-drift.ts`](../../packages/evidence/src/cargo-target-edge-drift.ts).
It never evaluates `cfg(...)` expressions, invokes Cargo, reads the filesystem,
or mutates input data.

## Input assumptions

- `targets`: non-empty bounded list (up to 32) of explicit target triple
  strings. Duplicates are deduplicated and sorted by code-unit order.
- `base` and `head`: arrays of `CargoFeatureEdgeObservation` records, one per
  target triple in `targets`. Each observation carries `source`, `trusted`,
  `selection` (`target`, `features`, `noDefaultFeatures`, `allFeatures?`), and
  a bounded `cargo metadata` snapshot whose resolved dependency nodes carry
  `features`.
- `correspondence`: shared caller-supplied mapping between opaque
  `basePackageId` / `headPackageId` values and `canonicalId` values.
- All observations are assumed to represent comparable normalized `cargo metadata`
  snapshots for the same root feature selection across the common target set.

## Divergence and removal rules

- For each target triple, `compareCargoFeatureEdges` validates provenance,
  feature selection parity, graph completeness, and correspondence uniqueness.
- Cross-target selection checks ensure `features`, `noDefaultFeatures`, and
  `allFeatures` match across all targets on both `base` and `head`.
- Resolved edges are grouped by `(fromCanonicalId, toCanonicalId, kind)` across
  all target triples, ignoring `deps[].name` aliases and raw `dep_kinds[].target`
  strings.
- Edges present on `base` and absent on every target in `head` are reported
  separately under `removed`.
- For each retained edge present on at least two target triples in both `base`
  and `head`, every ordered target pair `(leftTarget, rightTarget)` is compared:
  - Feature sets are deduplicated and compared by exact sorted feature names
    (not counts), so equal counts with different names are detected.
  - Pairs that already differed on `base` are ignored as pre-existing splits.
  - Pairs that agreed on `base` and differ on `head` are reported with
    `baseSharedFeatures`, `headLeftFeatures`, `headRightFeatures`,
    `headLeftOnlyFeatures`, and `headRightOnlyFeatures`.

## Bounds, diagnostics, and evidence limits

- Malformed structures, sparse arrays, empty target sets, or oversized target
  lists or feature arrays throw the fixed error
  `'invalid cargo target feature divergence input'` without echoing input data.
- Invalid or oversized per-observation graphs reuse the validation and bounds
  from `cargo-feature-edges.ts` (`1,000` packages, `10,000` resolved edges,
  `2,000` correspondence entries, `256` features, `128`-character feature names).
- Semantic, provenance, coverage, or feature-presence failures return
  `status: 'inconclusive'`, `evidenceLevel: null`, `diverged: []`,
  `removed: []`, and deterministic `diagnostics`:
  - `missing_target_snapshot`
  - `duplicate_target_snapshot`
  - `unexpected_target_snapshot`
  - `missing_node_features` (when a retained dependency node omits `features`)
  - `selection_mismatch` (within a target pair and across target triples)
  - All diagnostics forwarded from `compareCargoFeatureEdges` with `target`
    attached.
- `evidenceLevel: 'static_tool'` is assigned only when every target triple has
  exactly one `source === 'tool'`, `trusted === true` snapshot on both `base`
  and `head`, root feature selections match within and across targets, every
  graph is complete with `dep_kinds`, retained dependency nodes include
  `features`, and correspondence is unambiguous.

## Limitations and rollback

- Limitations: does not evaluate `cfg(...)` expressions, run Cargo, verify
  upstream snapshot authenticity, or claim that builds, tests, or runtime
  checks ran. Feature comparison operates on resolved dependency node
  `features` arrays as supplied; it does not trace which transitive feature edge
  caused a feature to be activated.
- Public exports, tool registrations, execution, UI, and policy remain
  unchanged.
- Rollback: remove `packages/evidence/src/cargo-target-feature-divergence.ts`,
  `packages/evidence/test/cargo-target-feature-divergence.test.ts`, this note,
  and `.changeset/cargo-target-feature-divergence.md`. No migrations, runtime
  flags, or public API changes need to be reverted.
