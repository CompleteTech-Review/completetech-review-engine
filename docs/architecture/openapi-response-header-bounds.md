# Offline OpenAPI response header integer bound widening

`compareOpenApiResponseHeaderBounds` is a sibling comparator to
`compareOpenApiResponseHeaders` in `@ctr/evidence`. It compares caller-decoded
OpenAPI 3.0.x or 3.1.x documents and reports newly possible integer values for
headers on the same path, method and explicit `2xx` response status.

`complete` covers only the documented inline integer subset and is not a general
API compatibility verdict. `inconclusive` emits a fixed diagnostic and suppresses
all findings when an inventory is malformed, ambiguous or uses unsupported
integer schema features. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset

The document shape, path and operation keys, explicit response status codes, and
response and header object fields follow the bounded subset described in
[response header removals](openapi-response-headers.md). Header names are
matched case-insensitively; duplicate case aliases in one response are
inconclusive. Only headers present in both versions with inline `type: integer`
schemas are compared. Header additions and removals remain owned by the
presence comparator.

An integer schema may contain only `type`, `minimum` and `maximum`. Each present
bound must be an inclusive safe integer, and a schema with both bounds must have
`minimum <= maximum`. A missing bound means that side is unbounded. References,
composition (`allOf`, `anyOf`, `oneOf`, `not`), exclusive bounds, extra integer
schema keywords, invalid values and reversed bounds are inconclusive. Inline
non-integer schemas are outside this comparison.

## Comparison semantics

Operations match by exact `(path, method)`, responses by exact explicit `2xx`
status, and headers by lowercase name. Removed operations, responses and headers
are ignored here, as are additions, non-`2xx` responses and schema changes that
only narrow a range. If the new minimum is lower or absent, the comparator emits
a `minimum` widening diagnostic. If the new maximum is higher or absent, it
emits a `maximum` widening diagnostic. Each diagnostic includes the previous
finite bound and the new finite bound, or `null` when that bound was removed.
Diagnostics are deterministic by path, method, status, header and side, and
carry `evidenceLevel: 'static_tool'`.

The comparator does no network resolution, schema inference, scoring or changes
to the existing header presence detector. The caller remains responsible for
providing complete, correctly bound documents and detecting duplicate JSON keys
lost during parsing.
