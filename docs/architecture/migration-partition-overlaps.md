# Migration partition overlaps

`compareMigrationPartitionOverlaps` compares caller-normalized range partition
inventories for sibling partitions under the same scoped `(schema, table)` parent
and remains internal to `@ctr/evidence`.

## Supported subset

- Exact, case-sensitive `schema` and `table` parent identities.
- Single safe-integer partition key (`partitionKeys` with length `1`).
- Half-open integer intervals `[lowerInclusive, upperExclusive)` with safe
  JavaScript integer endpoints and `lowerInclusive < upperExclusive`.
- Touching/adjacent intervals such as `[0, 10)` and `[10, 20)` do not overlap.
- Equal partition names under different scoped parents are independent and are
  never compared against each other.
- Overlap comparison uses a sorted sweep over each parent's child ranges and
  compares pairs in `after` against historical overlaps in `before`. Only newly
  intersecting pairs (or pairs whose intersection bounds changed) are reported;
  unchanged historical overlaps and corrected final states produce no overlap
  diagnostic for that pair.
- Source locations are caller-supplied, validated, sorted deterministically and
  attached to every overlap diagnostic.

## Conservative handling and bounds

- Incomplete inventories (`complete: false`) produce an inventory-level
  `incomplete-inventory` inconclusive result.
- Composite partition keys (`partitionKeys.length > 1`) produce a table-level
  `composite-partition-key` inconclusive result.
- Changed partition keys between `before` and `after` produce a table-level
  `changed-partition-key` inconclusive result.
- Default partitions (`default: true`) produce a table-level
  `default-partition-unsupported` inconclusive result.
- Unbounded partitions (`lowerInclusive: null` or `upperExclusive: null`)
  produce a table-level `unbounded-partition-unsupported` inconclusive result.
- Invalid intervals, malformed objects, duplicate table identities, duplicate
  partition names, duplicate keys, duplicate defaults, or invalid source
  references are rejected with an error.
- Traversal and output are bounded: at most 10,000 tables per inventory, 10,000
  partitions per table, 32 partition keys per table, 100 unique sources,
  100,000 pair checks per table sweep, and 1,000 emitted diagnostics per call.
  Exceeding the pair-check or diagnostic ceiling emits `pair-limit-reached` or
  `output-limit-reached` respectively and stops further emission.

## Limitations

- The helper is offline, performs no I/O, and does not mutate caller inputs.
- It does not parse or execute SQL, inspect catalog metadata, or infer that a
  database accepted or rejected a proposed partition layout.
- Provenance sets a maximum evidence level of `static_tool`; it does not imply
  that an external tool or database check ran.
- Shared package exports, runtime wiring, and evidence ceilings are unchanged.
