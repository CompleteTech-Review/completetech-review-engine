# ModelGuard output constant delta

`compareModelOutputConstantDelta` is an internal, offline, deterministic comparison of scalar JSON Schema `const` constraints on retained properties in decoded ModelGuard output schemas. It emits property paths and change categories only; constant literals are never included in diagnostics.

## Accepted subset and assumptions

- The root and nested objects use only `type: 'object'`, `properties`, and an optional `required` list of unique names declared by that object. Requiredness is validated for input shape but is outside this comparison.
- Property schemas must be one of the primitive types `string`, `number`, `integer`, `boolean`, or `null`, with only `type` and optional `const` keywords. References, compositions, arrays, and other keywords are unsupported.
- A present const must be a scalar compatible with its declared type. `integer` accepts safe integer numbers; `number` accepts finite numbers. No coercion occurs, so `false` and `0` differ. An omitted const is represented separately from explicit `null`, `false`, `0`, and `''`.
- Traversal is bounded to 20,000 nodes, depth 12, width 1,000, and string length 512. Property names match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

## Comparison and evidence

For properties retained under retained objects with the same primitive type, adding a const emits `newly-fixed-value`, changing a present const emits `changed-constant`, and removing a const emits `relaxed-constant`. Added or removed properties are not compared. Any unsupported input, invalid const/type pairing, changed primitive type, or object/primitive shape change makes the whole result inconclusive with no partial diagnostics. Results sort by path segments and then code, and are capped at `model_inferred`.

This helper does not validate runtime output, alter prompts, call providers, or claim that a model produced a value. It compares decoded schema descriptions under the assumptions above only.
