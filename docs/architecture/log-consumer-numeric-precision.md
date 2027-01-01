# Structured log consumer numeric precision

`compareLogConsumerNumericPrecision` compares caller-supplied structured log
producer integer domains before and after a change against explicitly identified
IEEE 754 binary64 integer consumers. Consumer requirements match producer fields
by exact stream name and complete path segment array, so equal leaf names under
different parents remain independent.

## Exact arithmetic and witness selection

Bounds are inclusive signed decimal integer strings parsed directly into
`BigInt` values, avoiding IEEE 754 rounding during input parsing. An integer is
considered exactly representable in binary64 when:

- its magnitude is at most `2^53` (`9007199254740992`), or
- its magnitude is at most `(2^53 - 1) * 2^971` (the largest finite binary64
  value) and all bits below the top 53 significand bits are zero.

Rather than treating every large integer as lossy, the comparator searches for a
concrete unrepresentable integer in `[min, max]` in constant time:

1. If `min` is not exactly representable, return `min`.
2. If `max` is not exactly representable, return `max`.
3. If `min === max`, the singleton is exact and there is no witness.
4. Otherwise, if `min < -2^53` or `min >= 2^53`, return `min + 1`; otherwise
   return `2^53 + 1` when it lies within `[min, max]`.

Diagnostics distinguish `newly-incompatible` contracts (the old domain had no
unrepresentable integer and the new domain does) from `existing-mismatch`
contracts (the old domain already contained an unrepresentable integer). Each
`binary64-precision-loss` diagnostic includes the deterministic decimal witness
and producer/consumer source locations.

## Supported subset and limitations

- Numeric representations must be supplied explicitly as `binary64_integer`,
  `exact_integer`, `string_decimal`, or `unspecified`. No default numeric
  representation is assumed; `unspecified` emits `unspecified-representation`
  and marks the result `inconclusive`.
- `exact_integer` and `string_decimal` consumers are not checked for binary64
  rounding loss.
- Incomplete streams (or absent streams inside an incomplete inventory) emit
  `incomplete-stream`, and absent fields or `bounds: null` emit
  `missing-bounds`; both mark the overall result `inconclusive`.
- Inputs are bounded to 1,000 streams, 10,000 producer fields, 1,000 consumers,
  10,000 requirements, 8 path segments, 4,096 digits per endpoint, and 20,000
  diagnostics. Endpoints must be canonical signed decimal integers (no floats,
  exponents, underscores, leading zeros, or `-0`). Source paths must be relative
  and free of `..` traversal.
- This is offline static metadata comparison only. It does not ingest real
  logs, infer numeric representations or bounds, modify schemas, or claim
  runtime validation. Its evidence ceiling is `static_tool`.
