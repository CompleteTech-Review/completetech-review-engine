# Offline OpenAPI required response properties

`compareOpenApiResponseProperties` compares caller-decoded OpenAPI JSON values.
It reports formerly required properties that disappear or become optional in an
inline object schema for a retained explicit success response with
`application/json` content. This is a narrow static comparison, not a complete
OpenAPI validator or compatibility verdict. `complete` means only that the
supported subset was compared; an empty result does not establish API
compatibility. `inconclusive` emits one fixed code and suppresses all field
findings if either document is unsupported, incomplete or ambiguous. Invalid,
cyclic, non-JSON or oversized graphs throw `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths and operations follow the bounded subset documented in
[the operation delta](openapi-operation-delta.md): ASCII path keys beginning
with `/`, eight lowercase HTTP methods, optional parameter arrays, optional
operation IDs, and response objects. Response keys are explicit three-digit
HTTP status codes. Default responses, ranges, references, extensions and
malformed status keys are inconclusive. Responses may contain only
`description`, `content`, `headers` and `links`; content and media entries must
be inline objects using the OpenAPI response media shape.

A candidate response must have an explicit `2xx` status and an
`application/json` media entry in both documents. The old response schema must
be an inline object schema with only `type: "object"`, `properties` and
`required`. If the new response keeps the media entry but omits its schema, the
comparator treats that schema as an empty object schema. A supplied new schema
must use the same inline object subset.
Properties must be inline objects with at most a string `type`. Composition,
references, additional schema keywords, non-object schemas, duplicate required
names and required names absent from `properties` are ambiguous and make the
whole comparison inconclusive. A missing `properties` or `required` list means
empty. Other media types and response examples are bounded but never returned.

## Comparison semantics

Operations match by exact `(path, method)`, statuses by exact three-digit code,
and media types case-insensitively. Removed operations, statuses, and media
types are left to their existing helpers. For every matching response, each
property required in the old schema produces a
`removed-required-response-property` diagnostic when it is absent from the new
schema's properties or absent from its required list. Optional additions and
unchanged required fields produce no diagnostics. Findings include path,
lowercase method, status, field name and `static_tool` evidence level; they are
ordered deterministically by path, method, status and field. Inputs are not
mutated, and output never includes examples or schema values.

## Bounds and limits

Both decoded documents, including uninterpreted data, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array, and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. The caller remains responsible for trustworthy complete decoding,
detecting duplicate JSON keys lost during parsing, authenticating execution and
binding documents to repository revisions. This helper does not resolve
references, fetch documents, invoke Spectral or another external validator, or
claim that tests, drills or load tests ran. Its evidence ceiling is
`static_tool`.
