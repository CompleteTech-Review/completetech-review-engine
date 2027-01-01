# Analytics property pair exclusions

`checkAnalyticsPropertyPairExclusions` checks explicit, event-scoped mutually
exclusive property pairs against caller-normalized emission site variants. Each
exclusion pair is unordered and resolved against the supplied
`AnalyticsEventInventory` schema.

A violation is reported only when both properties of a resolved exclusion pair
occur together in a single observed `(event, path, line, variant)` emission.
Alternative variants at the same call-site location are checked independently,
so mutually exclusive branches do not trigger violations. Property names shared
across distinct events remain independent.

Declarations are validated before completeness checks so malformed inputs fail
consistently:

- Self-referential pairs (`[a, a]`), duplicate pairs (including reversed order
  `[b, a]`), duplicate emission variants, duplicate emitted properties, invalid
  identifiers, invalid relative POSIX paths, and invalid line numbers are
  rejected.
- Contradictory declarations where both excluded properties are marked
  `required: true` for the same event in the supplied schema are rejected.
- Inputs are bounded to 1,000 events, 10,000 exclusion pairs, 1,000 emissions,
  and 10,000 total properties in each inventory.

Missing schema entries and incomplete observations are distinguished from clean
results and mark the output `status: 'inconclusive'`:

- `incomplete-schema` when `schema.complete` is `false`.
- `incomplete-inventory` when `complete` is `false`.
- `dynamic-properties` when an emission variant sets `hasDynamicProperties`.
- `undeclared-event` and `undeclared-property` when an exclusion or emission
  references an event or property absent from the supplied schema.

Violation pairs, violation lists, and diagnostics are sorted deterministically,
so output is stable under input reordering and inputs are never mutated. All
results and diagnostics are capped at `model_inferred`.

This helper is an internal `@ctr/evidence` module. It does not collect
property values, execute UI code, infer exclusions, inspect source files, or
prove inventory completeness. Runtime wiring and any evidence-level promotion
remain open.
