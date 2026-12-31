# Offline OpenAPI request array enum delta

`compareOpenApiRequestArrayEnums` compares caller decoded OpenAPI 3.1 documents.
It is an internal, narrow comparator, not a complete OpenAPI validator or a
compatibility verdict. `complete` covers retained inline JSON request object
properties that are arrays with homogeneous string or integer items. An empty
result does not establish API compatibility. Unsupported shapes return one
fixed `inconclusive` diagnostic. Invalid, cyclic, non JSON or oversized graphs
throw `invalid or oversized input`.

## Supported subset

Operations match by exact path and lowercase HTTP method, following the request
property comparators. Only inline `application/json` request bodies with an
inline object schema participate. Only inline array properties with `items`
containing `type: string` or `type: integer` and optional `enum` are compared.
Enum members must be unique strings or safe integers matching the item type.
References, tuples, extra item schema keywords, empty or duplicate enums, and
other item types are inconclusive. Ordinary scalar properties are ignored.

## Comparison and evidence

When an enum appears on an item schema that previously had no enum, the helper
emits `new-request-array-enum` with the new `allowedValues`. Since the earlier
schema accepted an unbounded set of that primitive type, it cannot name all
values excluded by the new enum. When both sides have enums, every prior member
missing from the new enum is reported as `removed-request-array-enum-values`.
Additions, widening, and pure reordering do not produce loss diagnostics. A
change between string and integer item types is inconclusive. Empty
intersections report all prior values as removed. Results are deterministic by
path, method, property, and value, and preserve JSON number versus string types.

Diagnostics carry `static_tool` evidence. This helper does not test request
serialization, resolve references, compare tuple positions, compare responses,
run Spectral or OpenAPI diff, or establish runtime compatibility. It has no
network access and does not imply that tests, drills, or load tests ran. Inputs
are not mutated and are bounded to 20,000 visited values, depth 14, 1,000 keys
or array elements, and 512 UTF-16 units per string or key.
