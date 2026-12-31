# Structured log field default drift

`compareLogFieldDefaultDrift` is an internal, offline helper that compares
caller-normalized `before` and `after` structured log consumer contracts for
changed scalar defaults on retained optional fields.

## Matching and comparison

- Entries match only when `stream`, `consumer`, and the exact nested `path`
  array are identical. Fields sharing a final segment under different parents,
  or belonging to unrelated consumers or streams, are never paired.
- Only fields marked optional (`required: false`) on both sides are compared.
  Required fields and fields whose requiredness changes are skipped.
- A missing `default` property (or `undefined`) is treated as undeclared and
  is kept distinct from an explicitly declared `false`, `0`, `""`, or `null`.
- When both sides declare a scalar default (`string`, finite `number`,
  `boolean`, or `null`) of the same type and the values differ under typed
  equality (`===`), a `default-changed` diagnostic is emitted with `stream`,
  `consumer`, `path`, `valueType`, `beforeLocation`, and `afterLocation`.
  Numeric strings are compared as strings without coercion. Cross-type pairs
  and unchanged values produce no diagnostic.
- Raw default values are omitted from diagnostics and errors.
- Diagnostics are sorted deterministically by `stream`, `consumer`, and `path`
  segments in UTF-16 code unit order.

## Bounds and validation

- Each inventory allows up to 10,000 field entries, nested paths of 1 to 8
  identifier segments, relative source location paths up to 512 characters with
  positive safe integer line numbers, and string defaults up to 4,096 UTF-16
  code units.
- Duplicate `(stream, consumer, path)` entries within an inventory, non-finite
  numbers, non-scalar defaults, malformed identifiers, and unsafe paths throw a
  generic `invalid input` error.
- Output is capped at 20,000 diagnostics.
- Both sides are validated before checking completeness. If either inventory has
  `complete: false`, the result is `status: 'inconclusive'` with a single
  `{ code: 'inconclusive' }` diagnostic.

## Evidence limits

- Evidence is capped at `static_tool`.
- This module compares caller-supplied declarations offline only. It does not
  read log payloads, infer defaults from application code, execute external
  tools, change public package exports, or alter blocking policy.
- Callers remain responsible for inventory completeness, normalization, and
  provenance.
