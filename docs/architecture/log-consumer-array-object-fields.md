# Log consumer array object fields

`compareLogConsumerArrayObjectFields` is an internal offline helper in
`@ctr/evidence` that checks consumers reading a required property of every
object in a repeated structured-log field across two caller-normalized producer
schema inventories.

## Input contract

- **Producer inventories (`before`, `after`)**: Each inventory carries a
  top-level `complete` flag and a versioned `contract` listing unique producers.
  Each producer declares events keyed by `(name, version)` (using
  caller-normalized event versions), an optional event-level `complete` flag
  (defaults to `true`), and a typed field tree.
- **Schema nodes**: Fields use explicit `kind` discriminants:
  - `primitive` (`string`, `number`, `boolean`, or `null`) with `required`
  - `object` with `required` and `properties`
  - `array` with `required`, explicit `allowEmpty` boolean, and a non-empty
    `variants` list of permitted element variants
    Each element variant has an explicit `id` and `kind`: `object` (`properties`),
    `array` (`allowEmpty`, `variants`), `primitive` (`type`), or `unavailable`
    (marking an incomplete element type inventory).
- **Consumers**: Each consumer has a unique `id`, `schemaVersion`, and
  `requirements`. Each requirement names a normalized `(event, eventVersion)`,
  an optional `producerId` filter (when omitted, every producer declaring that
  `(event, eventVersion)` is checked), and an explicit `elementPath` segment
  array using `ARRAY_ELEMENT_PATH_SEGMENT` (`'[]'`) for each array step. Paths
  must start and end with field identifiers and include at least one `'[]'`
  step.
- **Provenance**: Callers may supply `provenance` matching
  `TrustedToolProvenance` from `sarif.ts`.

All inputs must be plain objects with exact declared keys; unknown keys
(including log payloads or sample values) are rejected with `invalid input`.

## Semantics

For each matched `(producer, event, eventVersion)` pair where both events are
complete, the comparator splits `elementPath` at the final `'[]'` step:

1. **Container traversal**: Walks from the event root through the final `'[]'`
   step across all permitted element variants, preserving each traversed
   variant ID in `variantPath`. Optional parents above the repeated field (for
   example an optional enclosing object or optional array field) and empty
   arrays (`allowEmpty: true`) do not exempt elements from inspection: whenever
   objects exist in the repeated field, every permitted element variant must
   satisfy the leaf path. Similarly named flat keys (such as `items.sku` or a
   non-array object `items`) never match an explicit `'[]'` array step.
2. **In-element leaf guarantee**: Inside each reached element variant, the
   remaining path after the final `'[]'` step is guaranteed only when the
   variant is an `object` and every segment along that in-element path exists
   and has `required: true`.
3. **Regression detection**: A diagnostic is emitted only when the leaf was
   guaranteed across every reached element variant in `before` and is no longer
   guaranteed in at least one permitted element variant in `after` — even when
   the array field itself remains `required: true`:
   - `leaf-became-optional`: the leaf or an in-element ancestor became optional
     (`required: false`) in that variant.
   - `leaf-removed`: the leaf or an in-element ancestor disappeared from that
     variant, or a permitted element variant is not an object.

Unaffected element variants, unrelated field edits, other normalized event
versions, and leaves that were already optional or absent in `before` (including
under an already-optional in-element parent) produce no diagnostic. Diagnostics
attribute every regression to `producerId`, `consumerId`, `schemaVersion`,
`event`, `eventVersion`, `elementPath`, and `variantPath`, sorted
deterministically by code-unit order.

## Incomplete inventories, provenance and bounds

- If `before.complete` or `after.complete` is `false`, the comparator returns
  `status: 'inconclusive'` with `[{ code: 'inconclusive', reason: 'incomplete-inventory' }]`
  after validating all inputs.
- If a matched event has `complete: false`, that requirement receives
  `{ code: 'inconclusive', reason: 'incomplete-event', ... }` while other
  complete events remain comparable.
- If traversing a requirement path reaches an `unavailable` element variant in
  `before`, that requirement is `inconclusive` (`incomplete-element-types`). If
  reached in `after`, proven regressions on sibling variants are still reported
  alongside `incomplete-element-types`. An `unavailable` variant on an unrelated
  array field does not affect other requirements.
- `evidenceCeiling` is always `'static_tool'`. `evidenceLevel` is
  `'static_tool'` only when `provenance` is provided and passes
  `assertProvenance`; otherwise `evidenceLevel` is `'model_inferred'`. Invalid
  `provenance` throws `NormalizationError('invalid_provenance')`.
- Traversal and input bounds: at most 1,000 producers, 1,000 events per
  inventory, 10,000 schema nodes (fields and element variants) per inventory,
  depth 8 (counting fields and array boundaries), 1,000 consumers, 10,000
  requirements, 200,000 traversal steps, and 20,000 diagnostics. Identifiers are
  ASCII up to 128 characters (`[A-Za-z_][A-Za-z0-9_.-]{0,127}`), keeping `'[]'`
  unambiguous.

## Limitations

- Operates solely on caller-normalized synthetic schemas; it never ingests log
  payloads, infers consumer expectations, executes `promtool` or external tools,
  or reads runtime telemetry.
- Whole-event removal, outer parent presence regressions (where element leaves
  remain required), array cardinality bounds, and primitive type changes belong
  to adjacent comparators in `@ctr/evidence`.
- Shared package exports, specialist manifests, sandbox wiring, and any Tier 0
  baseline or model-only owner decisions remain outside this module.
