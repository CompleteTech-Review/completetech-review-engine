# Cargo feature impact analysis

`compareCargoFeatureImpact` is an internal, offline ArchGuard helper that connects
newly activated optional Cargo dependency edges from
[`cargo-feature-edges.ts`](../../packages/evidence/src/cargo-feature-edges.ts)
to retained workspace members. It follows the bounds, deterministic ordering, and
evidence conventions of
[`cargo-impact-paths.ts`](../../packages/evidence/src/cargo-impact-paths.ts) and
[`cargo-feature-edges.ts`](../../packages/evidence/src/cargo-feature-edges.ts).
It never invokes Cargo, reads the filesystem, claims a build executed, or mutates
input data.

## Supported input

`compareCargoFeatureImpact` accepts:

- `base` and `head`: `CargoFeatureEdgeObservation` records containing `source`,
  `trusted`, `selection`, and bounded `metadata` (`packages`,
  `workspace_members`, and `resolve`).
- `correspondence`: caller-supplied mappings from opaque `basePackageId` and/or
  `headPackageId` values to a `canonicalId`.
- `maxWitnessLength` (optional): integer in `[2, 256]` bounding returned witness
  and pre-existing path slices (default `32`).
- `maxImpactRecords` (optional): integer in `[1, 10000]` limiting total affected
  root records across all edges (default `10000`).

## Impact rules

- Only edges classified as `newly_enabled_optional` by `compareCargoFeatureEdges`
  are evaluated as newly activated optional dependencies.
- Retained workspace members are the intersection of `base` and `head`
  `workspace_members` mapped unambiguously through `correspondence`. Because node
  identity uses `canonicalId` rather than crate name, two versions sharing a name
  remain distinct.
- For each activated edge `(from -> to)` and each retained workspace root that can
  reach `from` in the `head` graph without passing through `to`, the helper computes
  the lexicographically smallest shortest simple witness `[root, ..., from, to]`
  using code-unit tie breaking.
- Each affected root is classified as one of:
  - `first_time_direct`: root is `from` and could not reach `to` in `base`.
  - `first_time_transitive`: root reaches `from` transitively and could not reach
    `to` in `base`.
  - `already_reachable_new_direct_edge`: root is `from` and already reached `to`
    via another path in `base`.
  - `already_reachable_new_transitive_edge`: root reaches `from` transitively and
    already reached `to` via another path in `base`.
- When a pre-existing path exists in `base`, `existingBasePath` reports the
  bounded deterministic shortest path in `base`.
- Witnesses longer than `maxWitnessLength` are truncated to the first
  `maxWitnessLength` entries with `witnessTruncated: true` and the full length in
  `witnessLength`.
- Disconnected workspace members that cannot reach an activated edge are omitted
  from `affectedRoots`.
- Cycles are handled without looping because reverse BFS distances strictly
  decrease along every reconstructed step.

## Completeness, bounds, and diagnostics

- All input size limits from `compareCargoFeatureEdges` apply (1,000 packages,
  1,000 workspace members, 1,000 resolve nodes, 10,000 resolved edges, 2,000
  correspondence entries, and 256 features), plus `maxWitnessLength` in `[2, 256]`.
- The aggregate record limit bounds retained output, including witness prefixes.
  Exceeding it returns `impact_limit_exceeded`, `complete: false`, and no impacts.
- Every dependency destination must have a resolve node on its side; missing nodes
  return `missing_dependency_node`, `complete: false`, and no impacts.
- Malformed, sparse, or oversized inputs throw a fixed
  `'invalid cargo feature impact input'` error without echoing input data.
- Workspace members missing from `correspondence` emit `unmapped_package_ref` even
  when they have no resolved edges.
- Missing resolve data, ambiguous correspondence, selection mismatches, non-tool
  observations, and untrusted observations return `status: 'inconclusive'`,
  `evidenceLevel: null`, and `impacts: []`.

## Limitations

- `evidenceLevel: 'static_tool'` is emitted only when both observations are
  trusted `tool` observations with matching selections, complete `resolve` graphs
  including `dep_kinds`, and unambiguous complete correspondence.
- The helper does not authenticate observation provenance, invoke Cargo, or claim
  that builds, tests, or runtime checks executed.
- Reachability is evaluated over canonical package nodes without modeling
  cfg-expression satisfiability or conditional feature propagation beyond the
  resolved edges supplied by the caller.
- Tier 0 sandbox execution, pinned tool versions, and runtime normalizer
  integration remain separate work.
