# Offline OpenAPI response header schema type changes

`compareResponseHeaderSchemaTypes` is an internal sibling comparator to
`compareOpenApiResponseHeaders` in `@ctr/evidence`. It compares two
caller-decoded JSON OpenAPI documents and reports declared primitive schema type
changes on response headers that survive on matching explicit `2xx` HTTP
responses. It is a narrow offline component interpretation of issue #509, not a
complete OpenAPI validator or a compatibility verdict.

`complete` means only that declared primitive header schema types were compared
for surviving headers across retained `(path, method, status)` triples within
the documented subset; an empty result never establishes API compatibility.
`inconclusive` emits a fixed code and suppresses all change diagnostics when
either document is unsupported, incomplete or ambiguous. Invalid, cyclic,
non-JSON or oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The supported document follows the existing `compareOpenApiResponseHeaders`
conventions: `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain object
`info`. Path keys begin with `/` and contain only ASCII letters, digits,
`_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase OpenAPI method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters) and a required plain
object `responses`.

Response keys must be explicit three-digit HTTP status codes matching
`^[1-5][0-9]{2}$`. `default` responses, range declarations such as `2XX` or
`4XX`, `$ref` entries, extensions (`x-...`) and malformed keys are rejected as
`inconclusive`. Each response value must be an inline plain object containing
only optional string `description` and optional plain object `content`,
`headers` and `links`.

Inside `headers`, each header name must match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`
and be unique case-insensitively within that response. Duplicate case variants
(such as `X-Rate-Limit` and `x-rate-limit`) are rejected as `inconclusive`. Each
header value must be an inline plain object containing only optional standard
Header Object fields (`description`, `required`, `deprecated`,
`allowEmptyValue`, `style`, `explode`, `allowReserved`, `schema`, `example`,
`examples`, `content`).

On explicit `2xx` responses, each declared header must also carry an inline
`schema` plain object with a single primitive `type` value: `'string'`,
`'integer'`, `'number'` or `'boolean'`. References (`$ref`), composite keywords
(`allOf`, `oneOf`, `anyOf`, `not`), missing schemas, missing `type`, non-primitive
types (`object`, `array`, `null`) and OpenAPI 3.1 `type` arrays are rejected as
`inconclusive`. There is no reference resolution or external fetching.

## Comparison semantics

Operations match by exact `(path, method)` pair, never `operationId`, and
responses match by exact explicit `2xx` status code. Deleted operations, added
operations, removed response codes, added response codes, media-type changes and
non-`2xx` header changes produce no diagnostics here.

On retained `2xx` responses, header names are matched case-insensitively.
Removed headers (owned by `compareOpenApiResponseHeaders`), added headers and
case-only renames with unchanged primitive types produce no diagnostics. Each
surviving header whose normalized name matches and whose declared primitive
schema type differs between the two documents produces:

- `code`: `'changed-response-header-schema-type'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: three-digit `2xx` status string
- `header`: normalized lowercase header name
- `beforeType`: declared primitive type in the first document
- `afterType`: declared primitive type in the second document
- `evidenceLevel`: `'static_tool'`

Findings are emitted in deterministic code-unit order by path, method, status
code and normalized header name. Inputs are not mutated. The validator version
belongs to this helper, not to either input document.

## Bounds, uncertainty and evidence limits

The contents of `info`, `parameters`, `content`, `links`, `example` and
`examples` are bounded but not interpreted, compared or retained in diagnostics.
Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo payloads, examples or unsupported data.

The caller must supply trustworthy, complete decoded documents, detect any
duplicate JSON keys lost during parsing, authenticate execution, and bind both
documents to the correct repository and revisions. Report data cannot assert
provenance, evidence level, tool execution or authorization. This helper stays
internal to `packages/evidence`; it does not change package exports, manifests
or runtime activation, and it does not run Spectral or OpenAPI diff.
