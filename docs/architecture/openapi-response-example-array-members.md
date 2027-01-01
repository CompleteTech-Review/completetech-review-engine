# OpenAPI response example array members

`compareOpenApiResponseExampleArrayMembers` is a direct internal comparator in
`@ctr/evidence`. It accepts two caller-decoded OpenAPI 3.0 documents and checks
inline `application/json` response examples against primitive `items.enum`
constraints on top-level array properties. It compares only explicit `2xx`
responses matched by exact path, lowercase method, status, media type and
example key.

A diagnostic is emitted only when the example property exists as an array on
both sides and the arrays are unchanged by JSON value identity. For each index
that is allowed by the old item enum but disallowed by the new item enum, the
output identifies that index. Members already invalid under the old enum are
not reported. Reordering enum values has no effect. Values are type-sensitive,
so a string token and numeric token remain distinct. Empty arrays produce no
finding.

The diagnostic has code `invalid-response-example-array-enum`, location fields
`path`, `method`, `status`, `mediaType`, `exampleName` and `property`, an
`indices` array of zero-based positions, and `evidenceLevel: static_tool`.
Output omits enum members and example contents. The caller must verify input
provenance before attributing `static_tool`; this helper performs no I/O,
parsing, or provenance verification.

## Input contract and limits

Inputs must be plain JSON graphs with OpenAPI `3.0.x`, `paths`, and optional
plain object `info`. Paths, path items, operations, responses, media entries,
object response schemas and examples follow the same restricted shape as the
scalar response example fit comparator: explicit three-digit statuses, supported
lowercase methods, inline object schemas and concrete media type keys. Only
`application/json` and explicit `2xx` response bodies are examined. The checked
property must be an inline array schema with exactly `type` and `items`; `items`
must be an inline primitive schema with exactly `type` and a non-empty unique
`enum`. Supported item types are string, integer, number, boolean and null.
Composition, references, extra item constraints and malformed supported schema
shapes make the comparison inconclusive. Referenced schemas and external
examples are never resolved.

Both full input graphs, including ignored response data, are bounded to 20,000
visited values, depth 16, 1,000 keys or array elements per container and 512
UTF-16 units per string or key. Invalid, cyclic, non-JSON or oversized graphs
throw the fixed error `invalid or oversized input`. Unsupported documents return
one `inconclusive` diagnostic and no partial findings.

Request examples, scalar property enums, nested array properties, general
schema validity, non-JSON media types, non-success responses, OpenAPI 3.1,
reference resolution, duplicate JSON keys lost by caller parsing, and evidence
beyond the static tool ceiling are outside this comparator. It does not prove
runtime behavior or API compatibility.
