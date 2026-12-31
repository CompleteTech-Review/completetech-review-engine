# Log field type variant loss

`compareLogFieldTypeVariantLoss` is an internal offline helper in
`@ctr/evidence` that compares caller-normalized declared log field type sets
for matching `(event, discriminatorValue, path)` identities across two
revisions of a producer inventory and a consumer inventory.

## Semantics

Each event declares one or more variants keyed by exact `discriminatorValue`.
Each field declares a non-empty, deduplicated array of value types (`string`,
`number`, `boolean`, `null`, or `object`) and an explicit boolean `required`
flag. An optional field (`required: false`) implicitly adds `missing` to its
effective type set. Fields including `object` must declare an explicit
`properties` array; fields without `object` must not declare `properties`.

For each field path present in all four inventories (`before.producer`,
`after.producer`, `before.consumer`, `after.consumer`), the helper compares
types accepted by the old consumer that are no longer accepted by the retained
consumer:

- `lost-accepted-type`: emitted by the producer in both revisions, accepted by
  the old consumer, and rejected by the new consumer.
- `producer-stopped-type`: emitted by the old producer, stopped by the new
  producer, accepted by the old consumer, and rejected by the new consumer.

Types that were not accepted by the old consumer or not emitted by the old
producer are not reported. Diagnostics identify fields using `path` segment
arrays so a literal key such as `a.b` stays distinct from nested fields `a`
then `b`. If a retained consumer drops `object` from a field while the producer
still emits it, `lost-accepted-type` is reported once at that parent path and
its descendants are not traversed. Sibling variants with the same path are
compared independently.

Output is sorted deterministically using code-unit comparisons on `event`,
`discriminatorValue`, `path` segments, `code`, and `witnessType`.

## Provenance and evidence level

The helper assigns `evidenceLevel: 'static_tool'` only when the caller supplies
a `provenance` object that passes `assertProvenance` from `sarif.ts`. When
`provenance` is omitted, the result uses `evidenceLevel: 'model_inferred'`.
Invalid `provenance` throws `invalid_provenance`.

## Input assumptions and limits

- Plain objects only, with unique event names per contract, unique
  `discriminatorValue` values per event, unique sibling field names, and unique
  `types` entries per field.
- ASCII identifiers and versions up to 128 characters; discriminator values up
  to 128 characters (`[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}`).
- Bounds per inventory: at most 1,000 events, 10,000 variants, 10,000 fields
  across all nesting levels, and 8 levels of fields per variant.
- At most 20,000 diagnostics per run.
- All four inventories and optional provenance are validated before checking
  completeness; malformed or oversized input throws `invalid input` (or
  `invalid_provenance`). If any valid inventory has `complete: false`, the
  result is `inconclusive` and retains all four source versions.

This helper never reads or retains log payloads, executes external tools, or
changes package exports, execution, UI, or policy. Caller-side sandbox and
normalizer integration and any owner decision on Tier 0 baselines remain open.
