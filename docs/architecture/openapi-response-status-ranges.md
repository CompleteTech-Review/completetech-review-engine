# Offline OpenAPI success response status coverage

`compareOpenApiSuccessResponseStatusRanges` compares two caller-decoded JSON
values and reports `2xx` status codes that lose all declared response coverage
on operations retained in both documents. It is a narrow offline component
interpretation, not a complete OpenAPI validator or a compatibility verdict.

For each status from 200 through 299, response selection follows OpenAPI's
precedence: an explicit status response, then the `2XX` class response, then
`default`. A selected response means the status is covered. Only statuses
covered in the first document and uncovered in the second are findings.
Adjacent lost statuses are grouped into deterministic inclusive `start` and
`end` intervals. Removed or added operations are ignored here so operation
removal findings remain owned by `compareOpenApiOperations`.

## Supported subset

The supported document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items contain only optional array `parameters`
and the eight lowercase OpenAPI method keys (`get`, `put`, `post`, `delete`,
`options`, `head`, `patch`, `trace`). Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), and a
required plain object `responses`.

Response keys must be `default`, a three-digit HTTP status matching
`^[1-5][0-9]{2}$`, or an uppercase class matching `^[1-5]XX$`. Each response
value must be an inline plain object containing only optional string
`description` and optional plain object `content`, `headers` and `links`.
References, extensions and malformed keys are inconclusive; references are
never resolved or fetched. The accepted class and default responses provide
coverage only for success statuses through this comparison.

`complete` means only that effective `2xx` response declaration coverage was
compared across retained `(path, method)` pairs within this subset. An empty
result never establishes API compatibility. `inconclusive` emits a fixed code
and suppresses all findings when either document is unsupported or ambiguous.
Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Bounds and non-goals

The contents of `info`, `parameters`, `content`, `headers` and `links` are
bounded but not interpreted or validated; response body compatibility is
outside this comparison. Each document is bounded to 20,000 visited values,
depth 12, 1,000 keys per object or elements per array and 512 UTF-16 units per
string or key, including unsupported data. Plain JSON objects and dense arrays
are expected. Error and diagnostic outputs never echo unsupported data.

The caller must supply trustworthy, complete decoded documents, detect any
duplicate JSON keys lost during parsing, authenticate execution, and bind both
documents to the correct repository and revisions. This helper does not modify
package exports or runtime wiring, and does not run a live OpenAPI tool.
