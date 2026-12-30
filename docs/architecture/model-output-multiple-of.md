# ModelGuard integer output multipleOf comparison

`compareModelOutputMultipleOf` is an internal, offline, deterministic comparison in `@ctr/evidence` for explicit `multipleOf` constraints on retained unconstrained `integer` properties inside decoded object schemas.

## Accepted subset and input limits

The accepted subset mirrors the object traversal, property path, and input-limit conventions from `compareModelNumericOutputBounds`:

- Objects may contain only `type: 'object'`, `properties`, and optional `required` lists of unique property names declared on the same object.
- Integer leaves (`type: 'integer'`) may contain only `type` and optional `multipleOf`. When present, `multipleOf` must be a positive safe integer (`Number.isSafeInteger(value) && value >= 1`).
- Other primitive leaves (`number`, `string`, `boolean`, `null`) may contain only `type`.
- Traversal is bounded to `20_000` nodes, depth `12`, width `1_000`, and string length `512`. Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

## Semantics

For otherwise unconstrained integers, an omitted `multipleOf` and `multipleOf: 1` are both equivalent to a divisor of `1`. Given effective positive safe integer divisors `d1` (before) and `d2` (after), the updated schema excludes formerly permitted multiples whenever `d1 % d2 !== 0`.

For retained integer properties under retained parent objects, diagnostics report:

- `tightened-multiple-of` when the new divisor does not divide the previous effective divisor, including newly added divisors (`d1 = 1, d2 > 1`), stricter multiples (such as `2` to `4`), and non-divisible smaller replacements (such as `6` to `4` or `10` to `3`).

`beforeMultipleOf` is included when the before schema explicitly specified `multipleOf`, and omitted when it was absent.

Equivalent divisors (including omitted vs `1`), relaxed divisors where `d1 % d2 === 0` (such as `6` to `3` or `4` to `1`), removed divisors, added or removed properties, and leaf type changes between non-object primitives produce no diagnostics. Diagnostics store `path` as an array of property name segments, keeping dotted property names such as `limits.window` distinct from nested paths such as `['limits', 'window']`. Output order is deterministic by path segments, then diagnostic code.

## Limitations, inconclusive handling, and evidence ceiling

The comparator intentionally excludes constrained integers (`minimum`, `exclusiveMinimum`, `maximum`, `exclusiveMaximum`, `enum`, `const`) because those keywords can make a changed divisor vacuous or interact non-trivially with the permitted value set.

Non-integer `multipleOf` leaves (`type: 'number'`), zero, negative numbers, fractions, nonfinite or unsafe numbers, non-numeric divisors, arrays, `$ref`, composition keywords (`allOf`, `anyOf`, `oneOf`, `not`), union type arrays, cycles, object-vs-leaf shape changes, and values exceeding input limits return a single `inconclusive` diagnostic with no partial findings.

Evidence is capped at `model_inferred`. This helper is internal to `@ctr/evidence`, makes no model or provider calls, and makes no claims about runtime validation or generated model output.
