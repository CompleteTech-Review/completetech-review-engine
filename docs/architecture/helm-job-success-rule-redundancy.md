# Helm Job success rule redundancy

`inspectHelmJobSuccessRuleRedundancy` identifies rendered `batch/v1` Indexed
Job `successPolicy.rules` entries whose every satisfying set of succeeded pod
indexes already satisfies an earlier valid rule in the same Job.

It uses the same normalized render-inventory input and supported interval
subset as `inspectHelmJobSuccessPolicyFit`:

- Only Jobs with `completionMode: 'Indexed'`, explicit positive safe-integer
  `completions`, and explicit `successPolicy.rules` are inspected.
- `succeededIndexes` must be a comma-separated list of nonnegative decimal
  indexes and inclusive ascending ranges (`0,3-7`). Whitespace, signs, leading
  zeroes (except `0`), empty elements, and descending ranges are ignored as
  unresolved.
- Omitted `succeededIndexes` represents the full completion domain
  `[0, completions - 1]`.
- Omitted `succeededCount` defaults to the cardinality of the rule's index set.
- Rules that are malformed, empty, outside `completions`, or have an
  unattainable `succeededCount` are ignored for redundancy comparisons.
- Incomplete or failed renders return no redundancy findings and preserve the
  `render-unavailable` unresolved entry.

For two valid rules — earlier rule `E = (A, k_E)` and later rule `L = (B, k_L)`
— intervals are merged into canonical disjoint ranges and compared using
`BigInt`-backed bounded interval arithmetic without expanding individual
indexes:

- `overlapCount = |A ∩ B|`
- `earlierOnlyCount = |A \ B|`
- `laterOnlyCount = |B \ A|`
- `forcedOverlapCount = max(0, k_L - |B \ A|)`

Rule `L` is subsumed by rule `E` if and only if
`forcedOverlapCount >= k_E`. Any set of indexes satisfying `L` can place at
most `|B \ A|` indexes outside `A`, so it must include at least
`forcedOverlapCount` indexes from `A ∩ B ⊆ A`. Conversely, when
`forcedOverlapCount < k_E`, selecting all of `B \ A` plus `forcedOverlapCount`
indexes from `A ∩ B` satisfies `L` without satisfying `E`.

Each entry in `redundantRules` reports the earliest subsuming rule index, the
redundant rule index, the document location (`templatePath` and
`documentIndex`), normalized required counts, index-set cardinalities, overlap,
set differences, and `forcedOverlapCount`.

This is a local static check on normalized render data. It does not simulate a
Kubernetes controller, alter chart data, or provide live cluster evidence. Its
evidence ceiling is `static_tool`.
