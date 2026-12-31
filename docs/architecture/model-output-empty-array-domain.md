# Offline ModelGuard output empty array domain

`compareModelOutputEmptyArrayDomain` compares caller-decoded object schemas and
detects retained array properties whose positive `minItems` exceeds the finite
primitive item domain while `uniqueItems` is true. Equality at the domain
capacity is valid. The helper emits `newly-impossible-required-property` when
the candidate makes a required property impossible,
`optional-property-invalid-when-present` when only supplying an optional
property is impossible, and `already-impossible-property` when the same
property was already impossible in the baseline. A removed or false
`uniqueItems` requirement does not produce an impossible-domain diagnostic.

The supported subset contains object schemas with declared array properties.
Array items must have an explicit primitive `type` or a nonempty union of
unique primitive type names, and a finite explicit primitive `enum`. A `null`
enum value contributes only when `null` is included in the item type. Integer
and number enum members use JSON number identity, so `1` is one distinct value
even when both `integer` and `number` types are allowed. Enum values outside the
declared types do not add capacity. Duplicate enum values, including duplicate
JSON numbers, are malformed and make the whole comparison inconclusive.
References, compositions, tuples, nonprimitive values, extra keywords, invalid
limits, or unsupported property schemas also make the comparison inconclusive
without partial diagnostics. `required` must contain unique declared property
names; omitted properties are optional.

Only properties represented as supported arrays in both schemas are compared.
The helper does not resolve references, interpret composition, validate runtime
output, invoke a model, or establish full schema compatibility. Inputs are
caller-decoded; duplicate object keys discarded by the decoder cannot be
detected. The decoded graph is bounded to 20,000 visited values, depth 12,
1,000 keys per object or array elements, and 512 UTF-16 units per string or
key. Malformed, cyclic, non-JSON, or oversized graphs throw
`invalid or oversized input`.

Results and diagnostics use `model_inferred` evidence and validator version
`1.0.0`. Focused offline verification uses
`packages/evidence/test/model-output-empty-array-domain.test.ts`.
