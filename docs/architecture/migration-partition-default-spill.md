# Migration partition default spill

`compareMigrationPartitionDefaultSpill` compares complete, caller-normalized integer
range-partition inventories for one unchanged parent table and partition key to find
explicit intervals that shrink or disappear and fall through to a default partition.
It remains internal to `@ctr/evidence` and performs no SQL parsing, SQL execution,
migration generation, or live catalog queries.

## Semantics

Each explicit partition is represented as a half-open interval
`[lowerInclusive, upperExclusive)` with safe JavaScript integer endpoints and
`lowerInclusive < upperExclusive`. Using `BigInt` endpoint arithmetic and a sorted
two-pointer interval subtraction sweep, the helper identifies uncovered sub-intervals
without enumerating keys.

- **`partition-default-spill`** is emitted for each displaced explicit sub-interval when
  the destination inventory defines a single default partition. The diagnostic records
  the former explicit child (`previousChild`), the destination default child
  (`defaultChild`), whether the default child identity changed (`defaultReplaced`), and
  caller-supplied source references.
- **`partition-gap`** is emitted instead when the destination inventory has no default
  partition, distinguishing a true gap from default spill.
- **No diagnostic** is emitted for a split, rename, or merge that remains fully covered
  by explicit replacement partitions, or when only the default partition identity
  changes while explicit bounds remain identical.
- **`inconclusive`** is returned for incomplete inventories (`incomplete-inventory`),
  changed parent tables (`changed-parent-table`), changed partition keys
  (`changed-partition-key`), duplicate child identities (`ambiguous-child-identity`),
  multiple default partitions (`multiple-default-partitions`), and overlapping explicit
  partitions (`overlapping-partitions`).

Schema, table, child, and partition key comparisons are exact and case-sensitive.
Touching intervals represent continuous coverage. Reordered partitions and source lists
produce identical output, and input arrays are not mutated.

## Input bounds

- Each inventory is limited to 10,000 partitions.
- Schema, table, child, and partition key identifiers are limited to 256 characters,
  with no leading/trailing whitespace or control characters.
- Explicit interval bounds must be safe JavaScript integers with
  `lowerInclusive < upperExclusive`. Default partitions must set `default: true` and
  omit both bounds.
- Source references are limited to 100 unique `{ path, line }` pairs with relative
  paths up to 512 characters and positive safe-integer line numbers.

## Evidence limitations

Results reflect only differences between caller-normalized partition inventories. A
`partition-default-spill` or `partition-gap` diagnostic **does not predict or prove data
loss**, row movement, migration failure, or runtime behavior. It does not inspect stored
rows or verify that any database test, dry-run, or live catalog check executed.
Provenance sets `maxEvidenceLevel` to `static_tool`; it records the maximum evidence
level this helper can support, not that an external tool ran.
