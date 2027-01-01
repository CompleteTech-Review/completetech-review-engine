# Offline OpenAPI request unique items

`compareOpenApiRequestUniqueItems` compares two caller-decoded OpenAPI
documents in a narrow inline subset. `complete` covers only that subset and is
not a full compatibility verdict. Unsupported shapes return one fixed
`inconclusive` diagnostic and suppress partial findings. Invalid, cyclic,
non-JSON or oversized object graphs throw `invalid or oversized input`.

## Supported subset

Documents use OpenAPI 3.0.x or 3.1.x with `paths` and optional object `info`.
Paths, path items, operations and request bodies follow the bounded inline
conventions of the neighboring request property comparators. Operations match
by exact path and method. Each request content entry must contain an inline
`schema`; media types match by their exact, case-sensitive key.

A request schema is either an explicitly typed root array or an explicitly
typed object with optional `properties` and `required`. Array schemas may
contain only `type: array`, optional boolean `uniqueItems` and optional
non-negative safe integer `maxItems`. Object properties with explicit simple
scalar types are ignored. Direct properties typed as arrays use the same array
schema subset. Nested objects, references, compositions, malformed types and
additional schema keywords are unsupported and make the entire comparison
inconclusive. References are not resolved.

## Comparison and evidence

For a retained operation, matching media type, and matching root array or
direct property array, the comparator reports `new-unique-request-items` when
`uniqueItems` changes from omitted or `false` to `true`. The diagnostic gives
the path, method and media type. `property: null` denotes a root request array;
a string property gives the direct object property location. Diagnostics are
ordered by path, method, media type and property, and carry `static_tool`
evidence.

An unchanged or relaxed constraint does not report. A prior `maxItems` of zero
or one also suppresses the finding because duplicate elements were already
impossible under that bound. New or removed operations, media types, arrays or
properties are not compared. Arrays nested below direct object properties are
outside the supported subset.

## Bounds and non-goals

Both complete decoded values, including ignored data, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller must supply trustworthy complete documents and detect
duplicate JSON keys lost during parsing. This helper does not fetch documents,
resolve references, generate clients, execute tests, or change publication
policy. Its static evidence does not establish runtime behavior or broad API
compatibility, and the helper is not added to shared exports.
