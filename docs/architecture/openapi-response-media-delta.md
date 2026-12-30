# Offline OpenAPI response media delta

`compareOpenApiResponseMedia` compares two caller-decoded JSON values. It is a
narrow internal comparator, not a complete OpenAPI validator or a compatibility
verdict. `complete` means only that this documented subset was compared; an
empty result never establishes API compatibility. `inconclusive` emits one fixed
code and suppresses removal diagnostics when either document is unsupported,
incomplete or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths and operations use the same bounded subset as
[the operation delta](openapi-operation-delta.md): ASCII path keys beginning
with `/`, the eight lowercase HTTP method keys, optional path and operation
parameter arrays, optional operation IDs, and required response objects.
Response keys are explicit three-digit HTTP statuses. Default responses, ranges,
references, extensions and malformed status keys are inconclusive. Inline
responses may contain only `description`, `content`, `headers` and `links`;
`description` must be a string when present and `headers` and `links` must be
plain objects when present.

A response `content` is optional and, when present, must be a plain object. Its
keys must be bare concrete media type names with one type token and one subtype
token, using ASCII letters, digits or `!#$&^_.+-`. Wildcards, parameters,
malformed names and duplicate names differing only by case are inconclusive.
Media type keys compare case-insensitively and are emitted in lowercase. A media
value must be a plain object containing only optional `schema`, `example`,
`examples` and `encoding`; `schema`, `examples` and `encoding` must be plain
objects when present. Their bounded contents are not interpreted. References in
the supported document, response or media object shapes are not resolved.

## Comparison semantics

Operations match by exact path and method. On retained operations, explicit 2xx
statuses match by exact status string. For a status present in both documents,
each media key in the first document and absent from the second produces a
`removed-response-media-type` diagnostic containing the path, lowercase method,
status, lowercase media type and `static_tool` evidence level. Additions and
unchanged types produce no diagnostic. Removed operations and statuses produce
no media diagnostic, avoiding duplication of their respective findings. Output
order is deterministic by path, method, status and media type. Inputs are not
mutated, and findings contain no response examples.

## Bounds and non-goals

Both entire decoded values, including uninterpreted schema, example, examples,
encoding, headers and links, are bounded to 20,000 visited values, depth 12,
1,000 keys per object or elements per array, and 512 UTF-16 units per string or
key. Plain JSON objects and dense arrays are expected. Error and diagnostic
outputs never echo unsupported data.

The caller must supply trustworthy complete documents, detect duplicate JSON
keys lost during parsing, authenticate execution and bind documents to the
correct repository and revisions. This helper does not resolve references, run
Spectral or OpenAPI diff, modify sandbox execution, or claim broad compatibility.
No test, drill or load test is implied.
