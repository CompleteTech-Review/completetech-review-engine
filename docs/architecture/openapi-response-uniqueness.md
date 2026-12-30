# Offline OpenAPI response array uniqueness

`compareOpenApiResponseUniqueness` compares caller-decoded OpenAPI JSON values.
It reports when a retained top-level array property in a retained successful
JSON response loses its `uniqueItems` guarantee. This is a narrow static
comparison, not a complete OpenAPI validator or compatibility verdict. A
`complete` result covers only this subset; an empty result does not establish
full compatibility. Unsupported or incomplete documents yield one fixed
`inconclusive` diagnostic. Invalid, cyclic, non-JSON or oversized input throws
`invalid or oversized input`.

## Supported inputs

The document uses OpenAPI 3.0.x or 3.1.x, an object `paths`, ASCII paths that
begin with `/`, the eight lowercase HTTP methods, and explicit three-digit
response status codes. Operations match by exact path and method. Responses
match by exact status, and only retained 2xx responses with
`application/json` content are compared. Media type matching is
case-insensitive. Response objects and content follow the bounded subset used
by the response number bounds comparator.

The response schema is an inline object with a `properties` object. Retained
properties are compared by exact name. An inline property with `type: "array"`
may contain `items` and a boolean `uniqueItems`; item schemas are not inspected,
so item-only edits do not affect this comparison. Omitted `uniqueItems` means
false. `uniqueItems: true` changing to false or being omitted produces
`lost-response-array-uniqueness`. Reverse changes, unchanged values and removed
properties produce no finding. A retained property changing between an array
and another type is inconclusive. References and malformed `uniqueItems`
values are unsupported and make the comparison inconclusive.

Diagnostics contain only a fixed code, path, lowercase method, status,
property name and `static_tool` evidence level. They do not include examples,
descriptions or schema bodies. Diagnostics are emitted in stable operation and
property order. Request compatibility is outside this helper.

## Limits and evidence

Both decoded documents, including uninterpreted data, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller is responsible for trustworthy complete decoding,
detecting duplicate JSON keys lost during parsing, and binding documents to
repository revisions. The helper does not resolve references, fetch documents,
run a live validator, or claim tests, drills or load tests ran. Its evidence
ceiling is `static_tool`.
