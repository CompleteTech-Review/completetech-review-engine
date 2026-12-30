# Offline OpenAPI read/write contracts

`compareOpenApiReadWriteContracts` compares caller-decoded OpenAPI 3.0 documents.
It is an internal structural comparator, not a complete OpenAPI validator or an
API compatibility verdict. A `complete` result covers only retained inline
`application/json` object properties in this subset. `inconclusive` emits one
fixed diagnostic and suppresses change findings when the document shape or a
relevant property schema is unsupported. Invalid, cyclic, non-JSON or oversized
graphs throw `invalid or oversized input`.

## Supported subset

Documents have `openapi` (`3.0.x`), `paths`, and optional plain object `info`.
Paths use the bounded ASCII form used by the other OpenAPI evidence helpers.
Path items accept optional parameter arrays and the eight lowercase HTTP method
keys. Operations accept optional parameter arrays, an optional string
`operationId` (up to 128 characters), an optional request body, and optional
responses. Operations match by exact path and method; operation IDs are ignored.

Request bodies are inline objects with optional string `description`, optional
boolean `required`, and a `content` object. Only the exact
`application/json` media entry participates. Responses are explicit three-digit
status entries with optional string `description` and optional `content`; only
their `application/json` entry participates. Each participating media entry
contains an inline object schema with `type: object` and optional inline
`properties`. Each property must have an inline schema object. Other property
schema keywords are bounded and not interpreted. References and composition
keywords (`$ref`, `allOf`, `oneOf`, `anyOf`, `not`) anywhere in a participating
property schema are unsupported. `readOnly` and `writeOnly`, when present, must
be booleans and cannot both be true.

## Comparison semantics

OpenAPI 3.0 treats omitted `readOnly` and `writeOnly` as false. On an operation
retained at the same path and method, a matching request property that changes
from not read-only to `readOnly: true` produces
`request-property-became-read-only`. For each explicit response status retained
under that operation, a matching response property that changes from not
write-only to `writeOnly: true` produces
`response-property-became-write-only`. Names are matched within their request
body or exact response status. Added or removed properties, operations,
statuses, media types, and unchanged flags produce no findings. Output ordering
is deterministic by path, method, request before response, status, and property.

Findings carry a versioned validator identifier and `static_tool` evidence level.
They describe declared OpenAPI changes only: they do not establish runtime
behavior, tests, API compatibility, or a breaking-change policy. The helper does
not fetch or resolve references, access a network, or claim evidence for runtime
execution. It remains internal and is not added to package exports.

Both entire decoded inputs, including ignored data, are bounded to 20,000 visited
values, depth 12, 1,000 keys per object or elements per array, and 512 UTF-16
units per string or key. Dense arrays and plain JSON objects are expected. The
caller remains responsible for trustworthy complete documents and detecting
duplicate JSON keys lost during decoding.
