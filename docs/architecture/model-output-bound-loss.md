# ModelGuard numeric output bound loss

`compareModelOutputBoundLoss` is an internal, offline, deterministic comparison in
`@ctr/evidence` for explicit numeric constraints on retained `integer` and `number`
properties inside decoded object schemas. It uses the numeric output bounds
validator's supported schema subset and effective endpoint rules.

For a retained numeric property, `weakened-minimum` reports when the lower bound
is removed or moves lower, and `weakened-maximum` reports when the upper bound
is removed or moves higher. Equal endpoints are a loss when an exclusive bound
becomes inclusive. Each diagnostic carries its side, the property path as an
array of segments, and the prior and current bounds when present. Dotted property
names remain a single path segment. Diagnostics are sorted by path and then side.

For integer properties, bounds are compared by the integer values they admit.
For example, `minimum: 1.2` and `exclusiveMinimum: 1` both admit integers from
`2` upward, while `maximum: 4.8` and `exclusiveMaximum: 5` both admit integers
through `4`. Such equivalent endpoint spellings do not produce a loss.

Objects may contain only `type: 'object'`, `properties`, and optional `required`
lists of unique declared property names. Numeric leaves may contain only
`type`, `minimum`, `exclusiveMinimum`, `maximum`, and `exclusiveMaximum`; bound
values must be finite numbers and `-0` is normalized to `0`. Other primitive
leaves (`string`, `boolean`, `null`) may contain only `type`. The decoded graph
is bounded to 20,000 nodes, depth 12, width 1,000, and string length 512.
Property names must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/`.

Nonfinite values, unsupported keywords, arrays, references, compositions,
cycles, object-versus-leaf shape changes, conflicting intervals, and input
limit violations return one `inconclusive` diagnostic without partial findings.
Every result carries `model_inferred` evidence. The checker does not execute
models, make provider calls, or claim observed output failures. Package exports
are unchanged.
