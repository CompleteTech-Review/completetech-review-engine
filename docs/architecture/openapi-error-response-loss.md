# Offline OpenAPI error response loss

`compareOpenApiErrorResponseLoss` compares caller-decoded OpenAPI documents and
reports removed explicit `4xx` and `5xx` response declarations on operations
retained at the same path and method. It is a narrow offline evidence helper,
not a complete OpenAPI validator or a statement about server behavior.

## Input assumptions

Inputs use OpenAPI `3.0.x` or `3.1.x`, plain JSON objects and dense arrays. The
supported subset has `paths`; optional object `info`; path items with optional
array `parameters` and the eight lowercase HTTP method keys; and operations
with required object `responses`, optional array `parameters`, and an optional
string `operationId` of at most 128 characters. Response declarations may use
three-digit HTTP status keys, uppercase class wildcards (`1XX` through `5XX`),
or `default`. Inline responses may contain only `description`, `content`,
`headers`, and `links` with the expected basic object/string shapes. A
`$ref`, malformed key, or unsupported shape makes the whole comparison
inconclusive. References are not resolved or fetched.

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array, and 512 UTF-16 units per string or key, including
ignored data. Invalid, cyclic, non-JSON, or oversized inputs throw the fixed
error `invalid or oversized input`.

## Comparison and evidence

Operations match by exact `(path, method)`. Removed operations are skipped here
because `compareOpenApiOperations` owns those findings. Added responses are
ignored. On a retained operation, each former explicit `4xx` or `5xx` code
missing as an exact declaration emits `removed-error-response-declaration`.
If no matching class wildcard and no `default` remains, it also emits
`lost-error-response-documentation`. A fallback therefore preserves applicable
documentation while still recording that the exact declaration disappeared.
Success codes and success response behavior are not classified.

Diagnostics sort by path, the comparator's fixed OpenAPI method order, status,
then declaration loss before documentation loss. They carry
`evidenceLevel: 'static_tool'` as a ceiling for this offline comparison. The
caller supplies trustworthy, complete decoded documents, handles duplicate
JSON keys lost during parsing, authenticates execution, and binds documents to
the correct repository revisions. This helper does not run tools, access live
systems, integrate with CI, or claim that an API behaves as documented. It adds
no shared export.
