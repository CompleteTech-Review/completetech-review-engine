# Supply manifest source roundtrip comparison

`compareSupplyManifestSourceRoundtrips` (`packages/evidence/src/supply-manifest-source-roundtrip.ts`) is an internal, offline comparator that evaluates two consecutive dependency review deltas to observe which source switches survived a follow-up push.

## Contract

- Both steps are normalized through `normalizeDependencyReviewDelta`, inheriting its binding validation, path safety checks, record limits, exact duplicate deduplication, and conflicting duplicate identity rejection.
- Both deltas must share the same `repository` and form an exact `first.headSha === second.baseSha` chain; a missing intermediate commit or repository mismatch throws `SupplyManifestSourceRoundtripError`.
- Only unambiguous removal and addition pairs in the first delta with an unchanged `(ecosystem, packageName, manifest, version)` tuple and distinct `source` values are tracked.
- Outcomes are separated into:
  - `restored` (`exact_reversal`): follow-up removes the intermediate source and adds back the initial source for the same version.
  - `retained` (`no_followup_change`): both deltas are complete and the follow-up leaves the slot unchanged (or performs a no-op remove/add of the same intermediate source).
  - `switched_again` (`followup_source_switch`): follow-up removes the intermediate source and adds a third source distinct from both initial and intermediate sources.
  - `inconclusive`: reported conservatively when either delta is incomplete (`incomplete_first_delta`, `incomplete_second_delta`, `incomplete_both_deltas`), when the follow-up removes an unexpected intermediate source (`unexplained_intermediate_source`), when only one side of a follow-up change is present (`partial_followup_change`), or when the follow-up introduces a competing version for the same `(ecosystem, packageName, manifest)` slot (`competing_version_change`).
- Entries and status buckets are deterministically ordered by code-unit comparison and frozen.

## Verification

`packages/evidence/test/supply-manifest-source-roundtrip.test.ts` covers exact reversals, retained changes, second source switches, same-name packages across manifests and ecosystems, incomplete inventories, unexplained intermediate sources, partial follow-up changes, simultaneous competing versions, ignored version upgrades and no-op first deltas, duplicate deduplication, stable ordering, missing intermediate commits, repository mismatches, and invalid bindings forwarded to `normalizeDependencyReviewDelta`.

## Scope and limitations

- Static observations only (`evidenceLevel: 'static_tool'`): no registry lookups, package installation, live GitHub calls, or risk scores.
- Remains internal to `@ctr/evidence` (not exported from `packages/evidence/src/index.ts`).
- Completeness flags are caller-supplied and not independently verified.
- SupplyShield tool-pack integration, live Tier 0 sandbox execution, and CI evaluation gates remain outside this change.
