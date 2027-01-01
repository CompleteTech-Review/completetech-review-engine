# Offline OpenAPI success status additions

`compareOpenApiSuccessStatusAdditions` compares two caller-decoded OpenAPI JSON
values and reports newly explicit 2xx status codes on operations present in both
documents. It is a narrow internal comparator, not a complete OpenAPI validator
or a compatibility verdict. `complete` means only that the supported subset was
compared; an empty result does not establish API compatibility. `inconclusive`
returns one fixed diagnostic and suppresses all addition findings when either
document is unsupported, incomplete or ambiguous. Invalid, cyclic, non-JSON or
oversized graphs throw `invalid or oversized input`.

## Input contract

The documents use OpenAPI `3.0.x` or `3.1.x`, a plain object `paths`, and
optional plain object `info`. Path keys begin with `/` and contain only ASCII
letters, digits, `_ . / { } ~ -`. Path items contain only optional array
`parameters` and the eight lowercase HTTP method keys. Operations contain only
optional array `parameters`, optional string `operationId` (up to 128
characters), and a required plain object `responses`.

Response keys are explicit three digit statuses (`^[1-5][0-9]{2}$`), uppercase
status ranges (`^[1-5]XX$`), or `default`. Each response value must be an inline
plain object containing only optional string `description` and optional plain
object `content`, `headers` and `links`. References, extensions, malformed
status keys and unsupported shapes make the comparison inconclusive. Nested
response data is bounded but not interpreted.

Both entire input values, including uninterpreted data, are limited to 20,000
visited values, depth 12, 1,000 keys per object or elements per array and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. Inputs are not mutated and diagnostic output does not include
response bodies.

## Comparison semantics

Operations match by exact `(path, method)` pair. Added or removed operations do
not produce findings. On a retained operation, an explicit 2xx status in the
second document produces `added-success-response` only when that exact status
was absent from the first document and was not already covered by a prior
`2XX` response range or `default` response. A status declared beneath prior
coverage is treated as a refinement and does not claim expanded success
coverage. Non-2xx additions are ignored. Findings are ordered by path, method
and status, and contain the path, lowercase method, status and `static_tool`
evidence level.

The caller must provide complete decoded documents, detect duplicate JSON keys
lost during parsing, authenticate execution and bind both documents to the
correct repository and revisions. This helper does not resolve references,
fetch network resources, run Spectral or OpenAPI diff, claim a client failure,
retain response bodies, or integrate with shared exports, CI, UI or live
systems. Its static output is not proof of runtime behavior.
