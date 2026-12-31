# ModelGuard output array item nullability

`compareOutputArrayItemNullability` compares caller-decoded object schemas in
the explicitly declared Draft 2020-12 dialect
(`https://json-schema.org/draft/2020-12/schema`). Object properties may contain
nested objects or homogeneous arrays whose items are one primitive type
(`string`, `number`, `integer`, or `boolean`), optionally unioned with `null`.
Union order is ignored. The array container may itself be nullable; this is
tracked separately and does not count as nullable array items.

For retained array paths with the same non-null item type, the helper reports
`array-items-became-nullable` or `array-items-became-non-nullable`. Paths are
arrays of `{ kind: 'property', name }` segments. Added and removed paths are
ignored. A retained path whose primitive type or node kind changes makes the
whole comparison inconclusive. Tuples, references, composition, unsupported
unions, malformed or partial schemas, and mismatched or undeclared dialects
also return a single inconclusive diagnostic. Inputs exceeding 20,000 visited
values, depth 12, width 1,000, or 512 UTF-16 units per string/key are rejected
as inconclusive.

Diagnostics and results carry `model_inferred` evidence. This is a schema
comparison only: it does not invoke a model, validate generated output, infer
downstream failure, or establish full compatibility. Duplicate JSON keys lost
during caller-side decoding cannot be detected. Focused verification uses
`pnpm --filter @ctr/evidence exec vitest run test/output-array-item-nullability.test.ts`.
