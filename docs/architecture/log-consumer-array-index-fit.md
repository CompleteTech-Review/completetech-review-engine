# Structured log consumer array index fit

`compareLogConsumerArrayIndexFit` is an internal offline validator that finds
retained structured-log consumers whose explicitly required zero-based element
index becomes unreachable after a producer reduces `maxItems`. It builds on the
array cardinality bounds model from `log-consumer-array-cardinality` and the
revision-paired producer/consumer matching style from `log-consumer-tuple-order`.

## Matching and semantics

Snapshots contain caller-normalized producer declarations (producer ID, event
name and version, variant ID, completeness flags, and field path segment arrays
with presence and bounds) and consumer declarations (consumer ID, schema version,
and indexed field requirements).

- Requirements match across `before` and `after` by `consumer.id`, `producerId`,
  `event`, `eventVersion`, `variantId`, and exact `path` segment array. Path
  segments are keyed with `JSON.stringify(path)` so dots inside segments are
  never flattened; `['a.b', 'c']`, `['a', 'b.c']`, and `['a', 'b', 'c']` remain
  distinct.
- Consumers present only in `before` or only in `after` are not retained and do
  not produce diagnostics.
- Only reductions of `maxItems` are checked (finite `after.maxItems` strictly
  less than a finite `before.maxItems`, or `before.maxItems === 'unbounded'`
  narrowed to a finite `after.maxItems`).
- A retained consumer moving to a valid position in the same revision (for
  example, changing `index` from `2` to `1` when `maxItems` narrows from `3` to
  `2`) produces no `index-unreachable` diagnostic.
- Unrelated variants retaining capacity remain independent from the variant
  whose `maxItems` shrank.

## Diagnostics

The validator separates impossible access, optional access that may still exist,
and uncertain joins:

- `index-unreachable`: `after.required` is `true`, `before.index` was reachable
  before the reduction (`before.bounds.maxItems === 'unbounded'` or
  `before.index < before.bounds.maxItems`), `maxItems` was reduced, and
  `after.index >= after.bounds.maxItems`.
- `optional-element-may-exist`: the element is not impossible
  (`after.bounds.maxItems === 'unbounded'` or
  `after.index < after.bounds.maxItems`), yet it may be absent because
  `after.index >= after.bounds.minItems`, the array field itself has
  `presence: 'optional'`, or the consumer marks the requirement
  `required: false`.
- `incomplete-scope`: the top-level snapshot, producer event, or variant is
  marked incomplete (or absent in an incomplete snapshot). Sets overall
  `status` to `'inconclusive'`.
- `missing-observation`: the field is absent or has `bounds: null` in `before`
  or `after` for a complete scope. Sets overall `status` to `'inconclusive'`.

Required indices that remain strictly within both `minItems` and `maxItems` on a
required array produce no diagnostic.

## Input limits and validation

Invalid input throws `new Error('invalid input')`. Limits per snapshot:

- `MAX_PRODUCERS`: 1,000
- `MAX_EVENTS`: 1,000
- `MAX_VARIANTS`: 2,000
- `MAX_FIELDS`: 10,000
- `MAX_PATH_SEGMENTS`: 8
- `MAX_CONSUMERS`: 1,000
- `MAX_REQUIREMENTS`: 10,000
- `MAX_DIAGNOSTICS`: 20,000 (output)

All `minItems`, finite `maxItems`, and `index` values must be non-negative safe
integers (`Number.isSafeInteger(v) && v >= 0`). Any finite `minItems` must not
exceed its `maxItems`. Duplicate or ambiguous producer IDs, event `(name,
version)` pairs, variant IDs within an event, field paths within a variant,
consumer IDs, or consumer requirements `(producerId, event, eventVersion,
variantId, path)` are rejected. Results are sorted deterministically by
`producerId`, `event`, `eventVersion`, `variantId`, `path`, `consumerId`,
`code`, and `index`.

## Scope and evidence ceiling

This helper performs deterministic static metadata comparison only. It omits
actual log events and payloads, makes no conclusions about delivered traffic,
and caps `evidenceCeiling` at `'static_tool'`. It is kept internal to
`@ctr/evidence`.
