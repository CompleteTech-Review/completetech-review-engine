# ModelGuard required property name fit

`compareModelOutputRequiredNameFit(before, after)` compares caller-decoded
object schemas. For example, an object that requires `ID` and has
`minProperties: 1` cannot satisfy `propertyNames: { enum: ['id', 'label'] }`.
Two allowed names provide enough capacity, but neither matches `ID`.

The helper compares the root and nested objects at matching property paths.
It emits one `newly-impossible-required-name` diagnostic per name excluded
by the candidate enum and required all the way from the root. It suppresses
the same conflict if it was already mandatory in the baseline. This covers
changes to the enum, a new required name on a matched object, and a previously
optional parent becoming required. Added or removed subtrees have no matched
descendants to compare.

Each `path` includes the forbidden name as its last segment. Comparison and
sorting use literal UTF-16 code units per segment, preserving case and
punctuation. A dot in a name stays inside one segment. Diagnostics omit the
enum list. Optional primitive properties may be omitted. If the candidate
forbids an optional object name or a required name beneath an optional
ancestor, the comparison is inconclusive because the branch can be absent.

## Scope and limits

- Objects require `type: 'object'` and a `properties` map. Declared names
  are 1–128 UTF-16 units long. An optional `required` list contains unique
  declared names. Omission means none are required. Leaves have only a
  primitive `type` of `string`, `number`, `integer`, `boolean` or `null`.
- `propertyNames` accepts an optional `type: 'string'` and an optional
  nonempty string `enum`. Order and duplicates have no effect. Missing
  `propertyNames` or a missing enum leaves names unrestricted. Boolean
  `additionalProperties` and nonnegative safe integer `minProperties` are
  accepted. The helper makes no capacity or overall satisfiability judgment.
- Each decoded graph is limited to 20,000 visited values, depth 12, 1,000
  entries per container and 512 UTF-16 units per key or string. Cyclic,
  non-JSON, malformed or oversized graphs, retained object/leaf mismatches,
  references, patterns, composition and unknown keywords yield a single
  `inconclusive` diagnostic with no partial findings. The caller is responsible
  for decoding, including duplicate object keys lost during parsing.

This internal offline helper uses validator version `1.0.0` and caps results
and diagnostics at `model_inferred`. It generates no responses, runs no
sandbox and leaves schema admission, package exports and UI unchanged.
Focused tests live in `packages/evidence/test/model-output-required-name-fit.test.ts`.
