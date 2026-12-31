# OpenAPI response header case collision comparison

`compareOpenApiResponseHeaderCaseFold` compares caller-decoded OpenAPI 3.0.x
and 3.1.x documents and reports newly competing spellings of a declared
response header. Header identity is ASCII case-insensitive. The comparator is
internal to `@ctr/evidence`, makes no network calls and does not execute
Spectral, a sandbox or a live integration.

`complete` means only that collisions were compared within the supported
subset. An empty result does not establish API compatibility. Unsupported or
incomplete documents yield one fixed `inconclusive` diagnostic. Cyclic,
non-JSON or oversized values throw `invalid or oversized input`.

## Supported subset

The supported document has an `openapi` version matching `3.0.x` or `3.1.x`, a
plain object `paths`, and optional plain object `info`. Path items support the
eight lowercase HTTP methods, optional array `parameters`, and no other fields.
Operations support optional array `parameters`, optional string `operationId`
of at most 128 characters, and required plain object `responses`. Response
keys must be explicit three-digit HTTP status codes matching
`^[1-5][0-9]{2}$`. `default`, status ranges, references, extensions and
malformed declarations are unsupported and make the result inconclusive.

Inline response objects support only `description`, `content`, `headers` and
`links`. Header names must match
`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Inline Header Objects support only
`description`, `required`, `deprecated`, `allowEmptyValue`, `style`, `explode`,
`allowReserved`, `schema`, `example`, `examples` and `content`. Header values
and unrelated fields are bounded but not interpreted. Only explicitly declared
header map keys participate; implicit protocol or server-generated headers are
not inferred. Request parameters are outside this comparator.

## Comparison semantics

Operations match by exact `(path, method)` and response entries by exact status
code. Header spellings are grouped by lowercase ASCII identity within each
individual response. For every pair of distinct spellings present after, emit
`new-response-header-case-collision` if that pair did not coexist in the same
retained response before. Thus a new two-spelling conflict emits one pair, a
third spelling joining an existing conflict emits the two newly competing
pairs, and unchanged collision pairs are not repeated. A collision that is
removed produces no diagnostic. Case changes of a lone spelling, other
operations, and other statuses do not interact.

Each diagnostic contains the path, method, status, normalized lowercase
header identity, sorted pair of exact declared spellings, and
`evidenceLevel: 'static_tool'`. Findings are sorted by path, method, status,
normalized header and spelling pair. Diagnostics do not retain Header Object
values, examples or schemas. Inputs are not mutated.

## Bounds and limits

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array, and 512 UTF-16 units per string or key, including
ignored fields. Plain JSON objects and dense arrays are expected. The caller
must supply complete decoded documents, detect duplicate JSON keys lost during
parsing, authenticate execution and bind both documents to the intended
revisions. The comparator does not decide policy, resolve references, validate
full OpenAPI conformance, or establish provenance. Evidence is capped at
`static_tool`.
