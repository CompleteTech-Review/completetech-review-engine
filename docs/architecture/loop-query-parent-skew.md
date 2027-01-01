# Loop query parent skew

`compareLoopQueryParentSkew` compares caller-normalized sibling collection
joins across two snapshots of a retained function and query site to expose any
single parent whose expanded join result now exceeds an explicit per-parent
materialization bound (`maxRowsPerParent`) while the aggregate joined row count
remains unchanged.

## Semantics

The module reuses `loop-query-join-expansion` conventions for supported join
shapes and cardinality products:

- Only `left` joins with caller-confirmed `independent` sibling correlations
  are estimated. Each join contributes `max(1, child count)` rows for a parent,
  preserving zero-match rows.
- `inner`, `right`, and `full` joins, `unknown` correlations, incomplete
  snapshots, missing cardinality factors (`null`), cardinality arrays whose
  length does not cover `parentIdentities`, and differing parent identity sets
  between snapshots produce an `inconclusive` result.
- Sites present in only one snapshot, or whose `joinIdentity` sets differ across
  snapshots, are not paired.
- Parents are matched by stable `parentIdentity` within a retained site, even if
  their array order changes between snapshots.
- Exact `BigInt` arithmetic is used for per-parent products and aggregate sums,
  and counts are reported as canonical base-10 strings so products exceeding
  `Number.MAX_SAFE_INTEGER` do not overflow or lose precision.

A `parent-skew-exceeded` diagnostic is emitted for each parent where
`beforeParentRows <= maxRowsPerParent`, `afterParentRows > maxRowsPerParent`,
and `beforeTotalRows === afterTotalRows`. Diagnostics are sorted
deterministically by `functionIdentity`, `siteIdentity`, and `parentIdentity`
using code-unit order, and include only identities, source coordinates, and
exact row counts—never row contents.

## Validation and bounds

Inventories are bounded to 10,000 sites, 100 joins per site, 100,000 parents per
site, and 1,000 decimal digits per integer string. Duplicate site, join, or
parent identities, contradictory function names for the same
`functionIdentity`, invalid source coordinates, invalid `maxRowsPerParent`
values (`< 1`), invalid cardinalities, and `one-to-one` cardinalities greater
than `1` are rejected.

## Scope and evidence level

Every result is `model_inferred`. This offline arithmetic does not parse SQL,
assume a database optimizer or query plan, estimate actual memory usage, inspect
or execute queries, or change public package exports. Identity stability,
independence claims, and exactness of supplied cardinalities remain caller
responsibilities.
