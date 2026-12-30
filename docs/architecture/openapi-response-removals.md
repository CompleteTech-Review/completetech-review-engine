# Offline OpenAPI success response removals

`compareOpenApiSuccessResponses` is a sibling comparator to
`compareOpenApiOperations` in `@ctr/evidence`. It compares two caller-decoded
JSON values and reports removed explicit `2xx` HTTP response declarations on
operations retained in both documents. It is a narrow offline component
interpretation of issue #509, not a complete OpenAPI validator or a
compatibility verdict.

`complete` means only that explicit `2xx` status code removals were compared
across retained `(path, method)` pairs within the documented subset; an empty
result never establishes API compatibility. `inconclusive` emits a fixed code
and suppresses all removal diagnostics when either document is unsupported,
incomplete or ambiguous. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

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
`headers` and `links`. References anywhere inside the supported document
levels are rejected as `inconclusive`; there is no reference resolution or
external fetching.

## Comparison semantics

Operations match by exact `(path, method)` pair, never `operationId`. Removed
operations and newly added operations produce no diagnostics here so
`removed-operation` findings owned by `compareOpenApiOperations` are never
duplicated. On retained operations, each explicit `2xx` status code present in
the first document and absent from the second produces:

- `code`: `'removed-success-response'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: three-digit `2xx` status string
- `evidenceLevel`: `'static_tool'`

Stable and added `2xx` responses, as well as removals of non-`2xx` codes (such
as `304` or `404`), produce no diagnostics. Findings are emitted in
deterministic order by path, method and status code. Inputs are not mutated.
The validator version belongs to this helper, not to either input document.

## Bounds and non-goals

The contents of `info`, `parameters`, `content`, `headers` and `links` are
bounded but not interpreted or validated; schema or payload changes inside a
retained response are outside this comparison. Each document is bounded to
20,000 visited values, depth 12, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key, including unsupported data. Plain JSON
objects and dense arrays are expected. Error and diagnostic outputs never echo
unsupported data.

The caller must supply trustworthy, complete decoded documents, detect any
duplicate JSON keys lost during parsing, authenticate execution, and bind both
documents to the correct repository and revisions. Report data cannot assert
provenance, evidence level, tool execution or authorization. This helper does
not modify `compareOpenApiOperations`, fixtures, shared exports, CI, UI or live
systems, and does not run Spectral or OpenAPI diff.
