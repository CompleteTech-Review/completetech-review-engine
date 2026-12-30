# ModelGuard numeric output bounds comparison

`compareModelNumericOutputBounds` is an internal, offline, deterministic comparison in `@ctr/evidence` for explicit numeric constraints on retained `integer` and `number` properties inside decoded object schemas.

## Accepted subset and input limits

The accepted subset mirrors the nested object convention from `compareModelNestedOutputSchemas`:

- Objects may contain only `type: 'object'`, `properties`, and optional `required` lists of unique property names declared on the same object.
- Numeric leaves (`type: 'integer'` or `type: 'number'`) may contain only `type`, `minimum`, `exclusiveMinimum`, `maximum`, and `exclusiveMaximum`. Bound values must be finite numbers; `-0` is normalized to `0`.
- Other primitive leaves (`string`, `boolean`, `null`) may contain only `type`. String constraints and array schemas remain separate validators.
- Traversal is bounded to `20_000` nodes, depth `12`, width `1_000`, and string length `512`. Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

## Semantics

When both inclusive and exclusive keywords appear on the same side of a numeric leaf, the helper reduces them to the single tighter effective bound (preferring exclusive at equal endpoints). Conflicting or empty intervals (`min > max`, or `min === max` when either bound is exclusive) are rejected as `inconclusive`; closed singleton intervals (`min === max`, both inclusive) are valid.

For retained numeric properties under retained parent objects, diagnostics report:

- `tightened-minimum` when a lower bound is newly added or becomes strictly greater (or changes from inclusive to exclusive at the same value).
- `tightened-maximum` when an upper bound is newly added or becomes strictly smaller (or changes from inclusive to exclusive at the same value).

Relaxed, removed, and unchanged bounds produce no diagnostics. Diagnostics store `path` as an array of property name segments, keeping dotted property names such as `metrics.latency` distinct from nested paths such as `['metrics', 'latency']`. Output order is deterministic by path segments, then diagnostic code.

## Inconclusive handling and evidence ceiling

Nonfinite numbers, draft-04 boolean exclusive bounds, unsupported keywords (`multipleOf`, `enum`, `minLength`, etc.), arrays, `$ref`, composition keywords (`allOf`, `anyOf`, `oneOf`), cycles, object-vs-leaf shape changes, conflicting intervals, and values exceeding input limits return a single `inconclusive` diagnostic with no partial findings.

Evidence is capped at `model_inferred`. This helper makes no provider calls and makes no claims about runtime validation or generated model output.
