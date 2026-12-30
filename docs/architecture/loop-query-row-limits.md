# Loop query row limits

`compareLoopQueryRowLimits` compares two caller-normalized inventories of read
sites to identify repeated reads that lose an explicit row limit or raise a
finite row cap. It follows the same `functionIdentity` and `siteIdentity`
convention as `compareLoopDataAccess`, using length-prefixed keys so identical
site names in different functions stay distinct and sites can be tracked across
moved files or changed line numbers.

## Supported subset

Each site carries a stable function identity, a stable site identity within that
function, display name, source path and line, multiplicity (`unknown`, `single`,
or `repeated`), and a normalized effective limit:

- `{ kind: 'finite', maxRows }` with a positive safe integer `maxRows`
- `{ kind: 'unbounded' }` for an explicitly unbounded read
- `{ kind: 'unknown' }` for dynamic or unresolved limits

For complete snapshots, the comparator reports only sites present in both
revisions whose `after` multiplicity is `repeated` and whose `before` limit is
`finite`:

- `row-limit-removed` when a previously finite limit becomes explicitly
  `unbounded`
- `row-limit-increased` when a previously finite cap increases to a larger
  finite integer

Single reads, reads that are no longer repeated, unchanged limits, decreased
caps, and unknown values do not produce diagnostics. Incomplete `before` or
`after` snapshots return an `inconclusive` diagnostic without comparing partial
inventories. Duplicate site identities within a function, contradictory display
names for one function identity, malformed paths, unsafe or non-positive finite
limits, non-finite `maxRows` values, and inventories above 10,000 sites are
rejected.

## Limitations

- The comparator does not parse, store, emit, or execute SQL, and it ignores
  extra properties such as raw query text.
- It relies on the caller to establish stable identities, effective limits, and
  snapshot completeness. Dynamic or unresolved limits must be passed as
  `unknown` and are never inferred.
- Every result remains `model_inferred`. Query limit hints are never converted
  into measured runtime, latency, or load-test estimates.
- This module stays internal to `@ctr/evidence` until the PerfLens Tier 0
  sandbox and normalizer integration lands.
