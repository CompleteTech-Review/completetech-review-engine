# Offline OpenAPI response example numeric bounds

`compareOpenApiResponseExampleNumbers` is a narrow offline companion to the
response example enum fit check. It compares caller-decoded documents and
reports when a retained inline named `application/json` example on a retained
success (`2xx`) response violates an explicit numeric bound on a retained
top-level numeric property.

Only OpenAPI `3.1.x` is supported. Numeric `integer` and `number` properties may
declare finite inline `minimum`, `maximum`, `exclusiveMinimum` and
`exclusiveMaximum` values. Constraints are conjunctive, so a diagnostic names
each violated keyword. Contradictory bounds are ambiguous and make the whole
comparison inconclusive. A finding requires the example to exist under the
same operation, status and name, have a finite numeric property value in both
documents, remain unchanged, and have been valid against the old numeric
bounds. Properties without old numeric bounds are treated as unconstrained.
Existing violations and edited example values are not reported.

Diagnostics contain the operation, response status, example name, property,
violated keyword and a JSON Pointer location to that bound. They never copy
example values or schema bounds. Findings are `static_tool` evidence only;
the comparator does not parse documents, verify provenance, access the network,
resolve references or perform general JSON Schema validation. Unsupported
OpenAPI dialects, references, composition, malformed supported structures and
ambiguous constraints return one fixed `inconclusive` diagnostic. Invalid,
cyclic, non-JSON or oversized input throws `invalid or oversized input`.

Inputs are bounded to 20,000 visited values, depth 16, 1,000 keys per object
or elements per array and 512 UTF-16 units per string or key. The helper is
not wired into runtime validators, manifests, execution, UI or policy.
