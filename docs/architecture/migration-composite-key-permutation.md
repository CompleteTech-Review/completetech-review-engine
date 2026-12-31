# Composite primary key permutations

`compareMigrationCompositeKeyPermutation` compares caller-normalized `before`
and `after` inventories of primary key declarations. A key survives only when
its `schema`, `table` and `constraint` match exactly, including case. Each
declaration supplies a `source` and column observations with a `name` and an
optional one-based `ordinal` within the key. Observation order has no meaning.

A `primary-key-permuted` diagnostic requires identical column membership and
different resolved orders. It includes the qualified identity, `beforeColumns`,
`afterColumns`, `firstDivergentOrdinal`, `unchangedPrefix` and the declaration
locations `beforeSource` and `afterSource`. For example, changing
`(tenant, region, id)` to `(tenant, id, region)` first diverges at ordinal 2
and preserves only `(tenant)`. Swapping the first two columns leaves an empty
prefix. Diagnostics are sorted by schema, table and constraint. Inputs are
left unchanged.

Unchanged orders, single-column keys with known order, additions, removals and
renames produce no permutation. A known membership change is excluded even
when positions are unavailable. [Primary key membership](migration-primary-key-delta.md)
and [index prefixes](migration-index-column-order.md) have separate checks.

## Unknown order and invalid input

Both inventories must declare `complete: true` for comparison. An incomplete
inventory yields `conclusive: false` and no diagnostics. Validation still runs
on both sides.

A missing or null ordinal, a repeated position, a gap in positions 1 through N
or a repeated column name makes the order unreliable. For an affected retained
key, `primary-key-order-unknown` identifies the uncertain side (`before`,
`after` or `both`) and both locations. The result is inconclusive, and other
retained keys are still compared. The helper never fills gaps from array
positions or deduplicates conflicting observations into a permutation.

Malformed input is rejected. The limits are 10,000 primary keys per inventory,
one declaration per schema-qualified table and 1–64 column observations per
key. Arrays must be dense. Identifiers must be nonblank, at most 256 characters
and free of ASCII control characters. Supplied numeric ordinals and source
lines must be positive safe integers. Each declaration has one relative source
path of up to 512 characters from `[A-Za-z0-9_./-]` with no empty, `.` or `..`
segments.

## Evidence limits

The caller establishes completeness, normalization and source attribution to
the reviewed revisions. Validator version `1.0.0` caps evidence at `static_tool`.
This internal helper runs offline and makes no claim that a tool, migration or
CI job ran. It does no SQL parsing or execution, predicts no query plan or
performance impact and makes no blocking decision.
