# Loop query sort work

`compareLoopQuerySortWork` compares two caller-normalized inventories of read
sites to identify repeated reads that acquire a requested sort without a
matching ordered access path. It follows the same `functionIdentity` and
`siteIdentity` convention as `compareLoopQueryRowLimits`, using length-prefixed
keys so identical site names in different functions stay distinct and sites can
be tracked across moved files or changed line numbers.

## Supported subset

Each site carries a stable function identity, a stable site identity within that
function, display name, source path and line, multiplicity (`unknown`, `single`,
or `repeated`), a normalized requested ordering, and an explicit caller
observation of ordered access path support:

- Ordering:
  - `{ kind: 'none' }` when no sort is requested
  - `{ kind: 'ordered', keys }` with 1 to 16 unique `{ field, direction }` keys
    (`asc` or `desc`)
  - `{ kind: 'unknown' }` for dynamic or unresolved ordering
- Ordered access path support:
  - `'supported'` when the caller observed a matching ordered access path
  - `'unsupported'` when the caller observed no matching ordered access path
  - `'unavailable'` when planner or index evidence is unavailable

For complete snapshots, the comparator evaluates matched sites whose `after`
multiplicity is `repeated` and whose `after` ordering is `ordered`:

- `unsupported-sort-introduced` when `after.orderedAccessPath` is
  `'unsupported'` and the prior revision was not an unsupported repeated sort
  and did not lack prior ordering, multiplicity, or planner evidence (for
  example, when an index becomes unsupported after reversing a sort direction or
  changing compound key order).
- `ordering-evidence-unavailable` when `after.orderedAccessPath` is
  `'unavailable'`, or when `after.orderedAccessPath` is `'unsupported'` but the
  prior revision had `'unavailable'` planner evidence, `'unknown'` ordering, or
  `'unknown'` multiplicity with an unsupported sort.

Existing unsupported repeated sorts, single reads, reads that are no longer
repeated, unordered reads, unknown `after` ordering, and supported ordering do
not produce diagnostics. Incomplete `before` or `after` snapshots return an
`inconclusive` diagnostic without comparing partial inventories.

Input inventories are bounded to 10,000 sites per snapshot and 16 keys per
ordering. Duplicate site identities within a function, contradictory display
names for one function identity, duplicate sort key fields, malformed paths, and
invalid ordering records are rejected. Output diagnostics are sorted
deterministically by length-prefixed site key and capped at 1,000 entries, with
`truncated: true` when additional diagnostics were omitted.

## Limitations

- The comparator does not parse, store, emit, or execute SQL, and it ignores
  extra properties such as raw query text.
- It does not infer index support from key strings alone. Reversed sort
  directions and changed compound key orders must be paired with explicit
  caller-supplied `orderedAccessPath` observations.
- Every result remains `model_inferred`. Sort observations are never converted
  into elapsed-time, latency, or load-test estimates.
- This module stays internal to `@ctr/evidence` until the PerfLens Tier 0
  sandbox and normalizer integration lands.
