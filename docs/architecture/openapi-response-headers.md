# Offline OpenAPI response header removals

`compareOpenApiResponseHeaders` is a sibling comparator to
`compareOpenApiOperations` and `compareOpenApiSuccessResponses` in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports removed
declared response headers on explicit `2xx` HTTP responses retained in both
documents. It is a narrow offline component interpretation of issue #509, not a
complete OpenAPI validator or a compatibility verdict.

`complete` means only that declared response header removals were compared
across retained `(path, method, status)` triples within the documented subset;
an empty result never establishes API compatibility. `inconclusive` emits a
fixed code and suppresses all removal diagnostics when either document is
unsupported, incomplete or ambiguous. Invalid, cyclic, non-JSON or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The supported document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and
the eight lowercase OpenAPI method keys (`get`, `put`, `post`, `delete`,
`options`, `head`, `patch`, `trace`). Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters) and a
required plain object `responses`.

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
`examples`, `content`). References (`$ref`) anywhere at document, path item,
operation, responses, response, headers or header levels are rejected as
`inconclusive`; there is no reference resolution or external fetching.

## Comparison semantics

Operations match by exact `(path, method)` pair, never `operationId`, and
responses match by exact explicit `2xx` status code. Deleted operations, added
operations, removed response codes and added response codes produce no
diagnostics here so findings owned by `compareOpenApiOperations` and
`compareOpenApiSuccessResponses` are never duplicated. Media-type changes inside
`content` and non-`2xx` header removals also produce no diagnostics.

On retained `2xx` responses, header names are compared case-insensitively.
Case-only renames produce no diagnostics. Each normalized header name present in
the first document and absent from the second produces:

- `code`: `'removed-response-header'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: three-digit `2xx` status string
- `header`: normalized lowercase header name
- `evidenceLevel`: `'static_tool'`

Findings are emitted in deterministic order by path, method, status code and
normalized header name. Inputs are not mutated. The validator version belongs to
this helper, not to either input document.

## Bounds and non-goals

The contents of `info`, `parameters`, `content`, `links`, `schema`, `example`
and `examples` are bounded but not interpreted, compared or retained in
diagnostics. Each document is bounded to 20,000 visited values, depth 12, 1,000
keys per object or elements per array and 512 UTF-16 units per string or key,
including unsupported data. Plain JSON objects and dense arrays are expected.
Error and diagnostic outputs never echo payloads, examples or unsupported data.

The caller must supply trustworthy, complete decoded documents, detect any
duplicate JSON keys lost during parsing, authenticate execution, and bind both
documents to the correct repository and revisions. Report data cannot assert
provenance, evidence level, tool execution or authorization. This helper does
not modify existing comparators, fixtures, shared exports, CI, UI or live
systems, and does not run Spectral or OpenAPI diff.
