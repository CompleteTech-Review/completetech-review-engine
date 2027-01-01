# Offline OpenAPI parameter examples and scalar enums

`compareOpenApiParameterExampleEnums` compares two caller decoded OpenAPI JSON
documents and reports retained inline parameter examples whose values were
allowed by the old scalar enum but are outside the new scalar enum. A complete
result covers only the supported subset described here; it is not an OpenAPI
validation result or a general compatibility verdict.

The comparator supports OpenAPI `3.0.x` and `3.1.x`, the eight lowercase HTTP
methods, path and operation parameter arrays, and inline parameters at `query`,
`header`, `path` and `cookie`. An operation parameter overrides a path parameter
with the same name and location. Header names match case insensitively; other
locations match case sensitively. It accepts scalar `string`, `number`,
`integer` and `boolean` enums and compares values with exact JSON type and value
identity. `null` enum values are outside this subset.

Parameter examples can be a direct scalar `example`, or named inline entries in
`examples` containing a scalar `value` and optional `summary` or `description`.
Each direct or named slot is matched by identity across the documents. A
diagnostic includes the affected path, method, effective parameter identity,
example identity and new value. Examples already outside the old enum, removed
examples, new examples and examples still inside the new enum produce no
diagnostic. A parameter may use either `example` or `examples`; declaring both
is ambiguous and makes the comparison inconclusive.

References are never resolved. Parameter references, named example references,
unsupported fields, duplicate parameter identities, unsupported enum shapes
and unknown enum schemas on a retained parameter with examples make the entire
comparison inconclusive. Inputs are bounded to 20,000 visited values, depth 12,
1,000 object keys or array elements, and 512 UTF-16 units per string or key;
invalid, cyclic, non-JSON or oversized graphs throw `invalid or oversized
input`. The helper has no network access and does not connect to evidence
policy, production wiring, shared exports or live OpenAPI services.
