# Offline OpenAPI request media loss

`compareOpenApiRequestMediaLoss` compares two caller-decoded JSON values. It is a
narrow internal comparator, not a complete OpenAPI validator or compatibility
verdict. `complete` means only that this documented subset was compared; an empty
result never establishes API compatibility. `inconclusive` emits one fixed code
and suppresses media removal diagnostics when either document is unsupported,
incomplete or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths and operations use ASCII path keys beginning with `/`, the
eight lowercase HTTP method keys, optional path and operation parameter arrays,
and optional operation IDs. Operations may have an inline `requestBody` with
optional string `description`, optional boolean `required`, and required `content`.
Request body references and unsupported fields are inconclusive; references are
never resolved. Other operation fields used by the neighboring response media
delta are accepted but are not interpreted here.

Request body `content` must be a plain object. Its keys must be bare concrete
media type names with one type token and one subtype token, using ASCII letters,
digits or `!#$&^_.+-`. Wildcards, parameters, malformed names and duplicate names
differing only by case are inconclusive. Media type keys compare case-insensitively
and are emitted in lowercase. A media value must be a plain object containing
only optional `schema`, `example`, `examples` and `encoding`; `schema`, `examples`
and `encoding` must be plain objects when present. Their bounded contents are not
interpreted.

## Comparison semantics

Operations match by exact path and method, never by `operationId`. For a retained
operation with an inline request body on both sides, each media key in the first
body and absent from the second produces a `removed-request-media-type`
diagnostic containing the path, lowercase method, lowercase media type and
`static_tool` evidence level. Additions and unchanged types produce no diagnostic.
Removed operations and request body presence changes produce no media diagnostic,
avoiding duplication of whole-operation and required-body checks. Output order is
deterministic by path, method and media type. Inputs are not mutated, and findings
contain no schemas, examples or request data.

## Bounds and non-goals

Both entire decoded values, including uninterpreted content, are bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array, and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. Error and diagnostic outputs never echo unsupported data.

The caller must supply trustworthy complete documents, detect duplicate JSON keys
lost during parsing, authenticate execution and bind documents to the correct
repository and revisions. This helper does not resolve references, fetch network
resources, modify sandbox execution, or make schema compatibility claims. No test,
drill or load test is implied.
