# Dependency ecosystem migration candidates

`findDependencyEcosystemMigrationCandidates` is an internal offline helper in
`@ctr/evidence`. It consumes caller-decoded dependency review changes through
[`normalizeDependencyReviewDelta`](dependency-review-delta.md) and groups removed
and added records that share an exact `packageName` and `manifest` while differing
in `ecosystem`.

## Classification and pairing limits

- Every surfaced group is labeled `classification: 'possible_classification_change'`
  with `evidenceLevel: 'static_tool'`.
- Both the `removed` and `added` sets retain their observed `ecosystem`,
  `packageName`, `manifest`, `version`, and `source` values.
- The helper never infers that packages across ecosystems are equivalent or that a
  migration occurred.
- Multiple removed or added records for the same `(manifest, packageName)` remain
  grouped without constructing a Cartesian product.
- Complete deltas distinguish `unambiguous_one_for_one` (one removed and one added
  record across different ecosystems) from `ambiguous_mixed` (any other grouping
  with differing ecosystems).
- Incomplete deltas set `status: 'inconclusive'` and `candidateKind:
'incomplete_delta'`, suppressing definitive pairing while keeping available
  observations visible for review.
- Same-ecosystem upgrades, one-sided changes, and same-name changes in unrelated
  manifests are excluded.

## Validation, bounds, and determinism

Binding checks (stale or mismatched `repository`, `baseSha`, `headSha`), exact
duplicate collapsing, conflicting duplicate rejection, field bounds, and the
10,000-record input limit are enforced by `normalizeDependencyReviewDelta` before
grouping. Ecosystem and package name comparisons are exact and case-sensitive,
including scoped names. Candidate groups are sorted by `(manifest, packageName)`
and observations by `(ecosystem, packageName, version, source)` using UTF-16 code
unit order, with deeply frozen output objects.

## Operational limits

This helper performs no registry calls, advisory lookups, network I/O, or live
execution. It is not exported from the `@ctr/evidence` package entry point.
