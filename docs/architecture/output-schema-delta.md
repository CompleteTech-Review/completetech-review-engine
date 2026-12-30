# Offline ModelGuard output schema delta

`compareOutputSchemas` compares two caller-decoded object schemas independently of
the existing token cost estimator. It is a narrow static helper for the declared
subset of ModelGuard output schema checks described under issue #576, not a full
JSON Schema validator, runtime validator, or compatibility verdict.

## Supported subset

Each input must be a plain JSON object with:

- `type`: `"object"`
- `properties`: a plain JSON object mapping exact property identifiers to inline
  property schemas
- `required` (optional): a dense array of unique property identifiers, each of
  which must be declared in `properties`; omission means no required properties

Property identifiers must match `/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/` and are
compared with exact case and spelling. Each property schema must be a plain JSON
object containing only `type`, where `type` is one of `string`, `number`,
`integer`, `boolean`, or `null`.

Any extra keyword at either level—including `$ref`, `allOf`, `anyOf`, `oneOf`,
`not`, `additionalProperties`, nested objects, arrays, union types, `enum`,
`format`, `title`, or `description`—is outside this subset and yields an
`inconclusive` result with all change diagnostics suppressed.

## Reported changes and ordering

When both revisions conform to the subset, `compareOutputSchemas` returns
`status: "complete"` and reports:

- `removed-required-property`: a required property in `before` is absent from
  `after.properties`
- `required-became-optional`: a required property in `before` remains in
  `after.properties` but is absent from `after.required`
- `changed-primitive-type`: a property present in both revisions changes between
  declared primitive types (`beforeType` and `afterType`)

Additive optional fields, additive required fields, removed optional fields, and
optional fields promoted to required do not emit diagnostics. Diagnostics are
ordered deterministically by UTF-16 code unit order of the exact property name
(`required-became-optional` before `changed-primitive-type` when both apply to
the same property). Inputs are never mutated.

## Output discipline and bounds

Diagnostics emit only identifiers and closed change or primitive-type categories;
free-form text and unsupported fields are never echoed. Both top-level results
and individual diagnostics keep `evidenceLevel: "model_inferred"`.

Before interpretation, each decoded graph is traversed and bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Cyclic graphs, sparse arrays, non-JSON values,
class instances, and oversized inputs throw the fixed error
`invalid or oversized input`.
Symbol keys, accessor properties, non-enumerable object properties, and array
properties other than dense indexed elements are also rejected.

## Limitations

This helper does not resolve references, execute prompts, call model providers,
run a sandbox or external tools, validate model outputs at runtime, modify cost
estimates, or assert that tests, drills, or load tests ran. Decoded objects do
not preserve duplicate JSON keys lost during parsing; the caller is responsible
for trustworthy decoding, provenance binding, and authorization.
