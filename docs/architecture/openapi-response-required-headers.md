# Offline OpenAPI response required header weakening

`compareOpenApiResponseRequiredHeaders` is a sibling comparator to
`compareOpenApiResponseHeaders` in `@ctr/evidence`. It compares caller-decoded
OpenAPI 3.0.x or 3.1.x documents and reports a retained response header whose
required guarantee changes from true to false on the same explicit `2xx`
`(path, method, status)` entry. It does not resolve references, schemas or
response bodies and makes no network calls.

`complete` means only that requiredness changes were compared within the
supported subset. An empty result does not establish API compatibility.
`inconclusive` emits one fixed diagnostic and no findings when a document uses
unsupported or ambiguous declarations. Cyclic, non-JSON or oversized values
throw `invalid or oversized input`.

## Supported subset

Documents must have an `openapi` version in `3.0.x` or `3.1.x`, a plain object
`paths`, and optional plain object `info`. Path and operation constraints match
the response header removal comparator: supported lowercase HTTP methods,
bounded path strings, optional array parameters and operation IDs, and required
plain object responses. Response keys must be explicit three-digit HTTP status
codes. Default responses, response ranges, references and extensions are
inconclusive. Response objects accept only `description`, `content`, `headers`
and `links`.

Header names must match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$` and are matched
case-insensitively. Duplicate case variants within one response make the
comparison inconclusive. Header declarations must be inline objects with only
the supported Header Object fields. A malformed `required` value is
inconclusive; references at the header declaration are also inconclusive.
Header Object `required` defaults to false in both supported OpenAPI versions,
so an omitted flag is optional, not unknown. A valid inline declaration with
`required: true` is the only required state this comparator reports.

## Comparison semantics

Operations match by exact `(path, method)`, statuses by exact code, and header
identity by lowercase name. For each retained explicit `2xx` header, a change
from `required: true` to `required: false` or omitted produces:

- `code`: `'weakened-required-response-header'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: explicit three-digit `2xx` status
- `header`: lowercase header name
- `evidenceLevel`: `'static_tool'`

Added headers, headers removed from the new document, new or removed response
statuses, non-`2xx` responses and deleted operations produce no finding here.
Header removal remains owned by `compareOpenApiResponseHeaders`. Case-only
renames do not change identity. Findings are deterministic by path, method,
status and header. Inputs are not mutated; diagnostics retain no header values,
examples or schema content.

## Bounds and non-goals

Each input is bounded to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key, including data
that is not interpreted. The comparator does not validate full OpenAPI
conformance, resolve references, interpret schemas or bodies, prove document
provenance, authenticate execution, or call external services. The caller is
responsible for supplying complete decoded documents and detecting duplicate
JSON keys lost during parsing. The helper does not change package exports or
the existing response-header removal comparator.
