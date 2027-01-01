# i18next object shape validation

`compareI18nextObjectShapes` checks whether decoded source and target i18next
resource trees satisfy caller-supplied lookup shape observations. It stays
internal to `@ctr/evidence` and emits `static_tool` diagnostics without loading
plugins, executing translation calls, or performing I/O.

## Supported input subset

The caller supplies:

- `file`: non-empty resource label (up to 1,024 characters).
- `source` and `target`: decoded JSON-like resource trees with plain object
  roots (`Object.prototype` or `null` prototype), dense arrays, strings, finite
  numbers, booleans, and `null`. Cycles, shared object references, sparse
  arrays, symbol keys, accessor properties, non-enumerable properties, and
  non-finite numbers are rejected.
- `sourceComplete` and `targetComplete`: whether each bundle is known to
  contain all relevant keys.
- `observations`: dense list of `{ path, expectation }` entries with explicit
  path segments (`string[]`) and one of four expectations:
  - `'string'`: default scalar string lookup.
  - `'object'`: explicit `returnObjects: true` lookup expecting a plain object.
  - `'array'`: explicit `returnObjects: true` lookup expecting a non-empty array.
  - `'joined-array'`: explicit `joinArrays` lookup expecting a non-empty array
    whose members are all strings.

Paths are never split on `.`, so a dotted literal key such as `['a.b']` stays
distinct from the nested key `['a', 'b']`. Duplicate `(path, expectation)`
observations are deduplicated, and output diagnostics are sorted
deterministically regardless of observation or property order.

## Diagnostic behavior

- Missing keys are separated from shape errors: absent keys in complete bundles
  emit `missing-source-key` or `missing-key`; absent keys in incomplete bundles
  emit `unknown-key` and mark the result `inconclusive`.
- When a known source key is absent (`sourceComplete: true`), checking stops at
  `missing-source-key` rather than also reporting `missing-key` on the target.
- A non-object ancestor that blocks traversal of a nested path emits
  `shape-mismatch` with `expected: 'object'`, `actual`, and `blockingPath`.
- Direct scalar-to-object or object-to-scalar replacements emit
  `shape-mismatch` against the expected shape.
- Empty arrays for `'array'` or `'joined-array'` expectations emit
  `empty-array`.
- Non-string members in `'joined-array'` values emit `non-string-array-member`
  with `memberIndex` and `actual` value shape.
- Conflicting expectations for the same path emit `conflicting-expectation`
  with the sorted expectation list and, when both bundles contain the key with
  different shapes, a `side: 'pair'` `shape-mismatch`.
- Diagnostics never include translated text or raw resource values.

## Bounds and evidence limits

Input and output sizes follow the `locale-resource-validation` bounds via
`I18NEXT_OBJECT_SHAPE_LIMITS` (20,000 nodes per tree, depth 32, 100,000
characters per string, 1,024 characters per key or path segment, 1,000,000
total characters per tree or observation path set, 5,000 observations, and
20,000 diagnostics).

Results carry `evidenceLevel: 'static_tool'` and cover only the supplied
synthetic observations and decoded trees. The helper does not parse call sites,
resolve i18next runtime options, fallbacks, namespaces, plurals, nesting, or
interpolation syntax.
