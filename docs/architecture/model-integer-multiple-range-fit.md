# ModelGuard integer output range and multipleOf fit

`checkModelIntegerMultipleRangeFit` is an internal, offline, deterministic validator in `@ctr/evidence` that detects `integer` output properties whose explicit numeric range contains no permitted `multipleOf` value.

## Accepted subset and input limits

The accepted subset follows `model-output-multiple-of.ts`:

- The root value must be an object schema (`type: 'object'`) containing only `type`, `properties`, and optional `required` (unique property names declared on the same object).
- Integer leaves (`type: 'integer'`) may contain only `type`, `multipleOf`, `minimum`, `exclusiveMinimum`, `maximum`, and `exclusiveMaximum`.
- When present, `multipleOf` must be a positive safe integer (`Number.isSafeInteger(value) && value >= 1`).
- Lower and upper bounds (`minimum`, `exclusiveMinimum`, `maximum`, `exclusiveMaximum`) must be safe integers (`Number.isSafeInteger(value)`). Negative zero (`-0`) is normalized to `0`.
- Other primitive leaves (`number`, `string`, `boolean`, `null`) may contain only `type`.
- Traversal is bounded to `20_000` nodes, depth `12`, width `1_000`, and string length `512`. Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

## Semantics

When both inclusive and exclusive bounds are present on the same side, the stricter bound wins (`exclusive >= inclusive` for lower bounds, `exclusive <= inclusive` for upper bounds).

Effective inclusive integer endpoints are computed with exact `BigInt` arithmetic:

- `lower = minimum.exclusive ? BigInt(minimum.value) + 1n : BigInt(minimum.value)`
- `upper = maximum.exclusive ? BigInt(maximum.value) - 1n : BigInt(maximum.value)`

Empty intervals (`lower > upper`) are reported distinctly from nonempty intervals that exclude every multiple:

- `empty-integer-range`: `lower > upper`, whether or not `multipleOf` is present.
- `no-multiple-in-range`: `lower <= upper`, `multipleOf > 1`, and the smallest multiple of `multipleOf` greater than or equal to `lower` exceeds `upper`. `firstAllowedMultiple` is serialized as a decimal string so values beyond `Number.MAX_SAFE_INTEGER` remain exact.

For negative ranges and zero-crossing ranges, `firstMultipleAtOrAbove` handles JavaScript's signed `BigInt` remainder operator so that `0` is recognized as a multiple of every positive divisor and negative intervals round toward `+Infinity`.

One-sided intervals, unbounded integers, `multipleOf: 1`, and omitted `multipleOf` produce no diagnostics when the interval is not empty. Diagnostics store `path` as an array of property name segments so nested paths (e.g. `['limits', 'window']`) remain distinct from literal dotted property names (e.g. `['limits.window']`). Output order is deterministic by path segments, then diagnostic code.

## Limitations, inconclusive handling, and evidence ceiling

The checker returns a single `inconclusive` diagnostic with no partial findings for:

- non-object roots or object/property shape violations,
- fractional, zero, negative, nonfinite, unsafe, or non-numeric `multipleOf`,
- float, unsafe, nonfinite, boolean (draft-04), or non-numeric bounds,
- constrained non-integer `number` schemas, arrays, `enum`, `const`, `$ref`, union type arrays, and composition keywords (`allOf`, `anyOf`, `oneOf`, `not`),
- cycles, accessors/throwing getters, or inputs exceeding node/depth/width/string limits.

Evidence is capped at `model_inferred`. This helper is internal to `@ctr/evidence`, leaves provider validation and activation untouched, and makes no claims about runtime model output. Local fixture evaluation (`fixtures/evaluation/model-integer-multiple-range-fit-v1/corpus.json`) scores precision and recall with inconclusive cases tracked separately; external evaluation floors remain open for owner definition.
