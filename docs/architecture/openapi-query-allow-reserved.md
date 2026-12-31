# Offline OpenAPI query `allowReserved` comparison

`compareOpenApiQueryAllowReserved` is an internal, offline comparator in
`@ctr/evidence`. It compares two caller-decoded OpenAPI JSON values and reports
changes to the effective `allowReserved` value for retained inline query
parameters on matched `(path, method)` operations. It does not create or send
HTTP requests and does not establish client or API compatibility.

`complete` means that the supported inline parameter subset was compared. An
empty result says only that no supported retained query parameter changed this
setting. `inconclusive` returns one fixed diagnostic and suppresses any partial
change results when a document or declaration is unsupported, incomplete or
ambiguous. Invalid, cyclic, non-JSON or oversized inputs throw the fixed error
`invalid or oversized input`.

## Supported subset and matching

Documents use OpenAPI `3.0.x` or `3.1.x`, a plain object `paths`, and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items support only optional `parameters` and the
eight lowercase HTTP method keys. Operations support only optional
`parameters`, `operationId` and plain object `responses`. References, extension
fields and extra fields at these levels are unsupported.

Parameters are inline plain objects with only `name`, `in`, optional boolean
`required`, optional plain object `schema`, optional string `style`, optional
boolean `explode`, and optional boolean `allowReserved`. Locations are
`query`, `header`, `path` and `cookie`. Names match
`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`; path parameters require
`required: true`. Duplicate `(name, location)` pairs in one parameter list are
ambiguous and make the result inconclusive. Parameter references are not
resolved. Operation declarations override path declarations with the same
location and name. Header names match case-insensitively; other names match
case-sensitively. Same-named query and header parameters remain distinct.

Operations match by exact `(path, method)`, not `operationId`. Added and
removed operations and parameters are ignored. Only retained query parameters
are compared; other parameter locations do not produce diagnostics.

## Effective value and diagnostics

For each retained query parameter, omitted `allowReserved` means `false`.
Explicit `false` is equivalent to omission. A changed effective value produces
`changed-query-allow-reserved` with the path, method, query parameter name,
`before`, `after`, and `evidenceLevel: 'static_tool'`. The values describe the
first and second input in that order. Diagnostics have deterministic ordering
and use the parameter spelling from the second document. Inputs are not
mutated.

## Bounds and limits

Each input is limited to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. The
comparator does not parse OpenAPI text, resolve external references, simulate a
client, perform network access, integrate with sandbox policy, or run live
checks. The caller must supply complete decoded documents, detect duplicate
JSON keys lost during parsing, and associate both documents with the intended
revisions.
