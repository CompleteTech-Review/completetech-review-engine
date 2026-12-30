# JourneyWise analytics event cardinality

`compareAnalyticsEventCardinality` compares scalar versus repeated (array) property
shapes for matched analytics events between caller-normalized `before` and `after`
inventories. It is an internal evidence helper complementing
`analytics-event-delta` and is not re-exported from `@ctr/evidence` or wired into
the JourneyWise runtime or manifest.

## Supported input subset

Each inventory supplies a `complete` flag and an array of event declarations.
Each event contains an exact, case-sensitive `name` and an array of property
declarations with:

- `path`: dot-separated property path for flat or nested fields (for example
  `id` or `cart.items.sku`), up to 16 segments and 256 characters.
- `cardinality`: `'scalar'`, `'array'`, or `'unknown'`.
- `itemType`: optional declared element type for `'array'` or `'unknown'`
  properties. Omitting `itemType` or setting it to `'unknown'` marks the item
  type as unknown metadata. Supplying `itemType` on a `'scalar'` property is
  rejected.
- `required`: boolean flag (both optional and required matched properties are
  compared for shape changes; changes to `required` alone are not reported here).
- `location`: relative source location `{ file, line }` with no leading slash,
  backslashes, Windows drive prefix, control characters, or `.` / `..` segments,
  and an integer `line` in `1..1_000_000`.

Inventories are bounded to 1,000 events and 10,000 total properties. Duplicate
event names, duplicate property paths within an event, invalid identifiers,
paths, types, or locations, and oversized inputs throw deterministically. Both
sides are validated even when one inventory is incomplete.

## Diagnostics

Comparisons run only on events and property paths present on both sides. New or
removed events and properties are not reported as cardinality mismatches.

- `scalar-became-array`: a matched property changed from `'scalar'` to `'array'`.
- `array-became-scalar`: a matched property changed from `'array'` to `'scalar'`.
- `incompatible-array-item-type`: both sides are `'array'` with different known
  `itemType` values.
- `unknown-shape-metadata`: either side has `cardinality: 'unknown'`
  (`reason: 'unknown-cardinality'`), or both sides are `'array'` and at least one
  side lacks a known `itemType` (`reason: 'unknown-item-type'`). These are
  reported separately from definite mismatches and set `status` to `'inconclusive'`.
- `inconclusive` (`reason: 'incomplete-inventory'`): returned with no
  speculative deltas when either inventory has `complete: false`.

Diagnostics are sorted deterministically by exact event name and property path,
carry `evidenceLevel: 'model_inferred'`, and retain only field identities, source
locations, and (for item-type mismatches) declared item types. Inputs are never
mutated, and extra fields on input objects are ignored.

## Evidence limits

All diagnostics are capped at `model_inferred`. This helper runs offline on
caller-supplied metadata only; it does not collect analytics, inspect payload
values, parse source files, prove runtime failures, or imply that tests, drills,
or CI checks executed. Completeness and normalization provenance belong to the
caller. Integration into the JourneyWise runtime or manifest and any future
evidence-level decision remain open.
