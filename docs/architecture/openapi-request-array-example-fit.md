# Offline OpenAPI request array example fit

`compareOpenApiRequestArrayExampleFit` compares two caller-decoded OpenAPI 3.0
or 3.1 documents. It reports a retained explicit inline `application/json`
request example when the same JSON array was accepted under the earlier array
schema and becomes invalid after `uniqueItems: true` is introduced. It checks
the media-level `example` and inline named entries under `examples`; external
values and `$ref` examples are unavailable and are not resolved.

The example must be unchanged and its earlier schema must not already require
uniqueness. Duplicate detection uses JSON value equality: object member order
does not matter, array order does, finite numbers compare by numeric value, and
JSON types remain distinct. Each finding identifies the operation, media type,
example key and first pair of zero-based duplicate indices. Diagnostics never
contain example payloads.

The check supports inline array schemas with `items`, `minItems`, `maxItems`
and boolean `uniqueItems`; it does not validate other schema constraints. A
reference or composition on the array or item schema, malformed relevant
structure, or unsupported example shape makes the comparison inconclusive.
Examples are limited to 100 array elements and 100 members at each compared
object or nested array. Both decoded documents are bounded to 20,000 visited
values, depth 16, 1,000 object keys or array elements and 512 UTF-16 units per
string or key. Invalid, cyclic, non-JSON or oversized graphs throw
`invalid or oversized input`.

This is local `static_tool` evidence only. It performs no parsing, I/O,
reference resolution, general validation or runtime request checks. Callers
must provide trusted complete documents and account for duplicate JSON object
keys discarded during parsing.
