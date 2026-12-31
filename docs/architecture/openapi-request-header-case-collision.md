# Offline OpenAPI request header case collisions

`compareOpenApiRequestHeaderCaseCollisions` compares two caller-decoded JSON
values. It detects newly ambiguous request header definitions where two or more
distinct header spellings survive on the same `(path, method)` operation and
fold to the same ASCII lowercase name. This is an internal offline helper
following `openapi-required-parameters.ts` in `@ctr/evidence`, not a full
OpenAPI validator or an API compatibility verdict.

`complete` means only that request header spellings in the supported subset
were checked for newly introduced ASCII case collisions. An empty result does
not establish API compatibility. `inconclusive` emits one fixed code and
suppresses all findings when either document uses unsupported or ambiguous
structures. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset

Documents must contain `openapi` (`3.0.x` or `3.1.x`) and a plain object `paths`,
with optional plain object `info`. Path keys begin with `/` and contain only
ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional
parameter arrays and the eight lowercase HTTP method keys. Operations contain
only optional parameter arrays, optional string `operationId` (at most 128
characters), and optional plain object `responses`.

Parameters are inline plain objects containing `name`, `in`, optional boolean
`required`, and optional plain object `schema`. Only `query` and `header`
locations are supported. Names use ASCII letters, digits, `_ . -`, start with a
letter, digit or `_`, and are at most 128 characters. References (`$ref`) and
unsupported parameter fields or locations make the result inconclusive. Schema
contents, parameter values, `required` flags and `responses` (including response
headers) are bounded but not interpreted.

`Accept`, `Content-Type` and `Authorization` headers are excluded regardless of
ASCII case, matching OpenAPI's ignored header parameter rules and
`openapi-required-parameters.ts`.

## Override and collision semantics

Each parameter array is validated using exact `(in, name)` identity, preserving
ASCII case. Duplicate exact declarations within a single parameter array are
ambiguous and make the result inconclusive. Distinct spellings that differ by
ASCII case (for example `X-Tenant` and `x-tenant`) are kept so they can be
evaluated after inheritance and overrides.

Effective operation parameters start from path-level declarations (origin
`'path'`) and apply operation-level declarations (origin `'operation'`) by
exact `(in, name)` identity. An operation-level parameter only replaces a
path-level parameter with the exact same spelling; it does not suppress a
different casing inherited from the path item.

After computing effective parameters for each `(path, method)` operation, only
non-reserved `header` parameters are grouped by ASCII lowercase name. Query
parameters differing only by case are allowed and do not collide. Different
paths or HTTP methods are independent operations.

A group with two or more distinct surviving spellings is a collision. For each
operation in the newer document, a collision is reported when that
`(path, method, normalizedName)` collision did not already exist in the older
document. This covers newly colliding retained operations, inherited path-level
collisions, and collisions on newly added operations. Preexisting collisions
(same `(path, method, normalizedName)` already colliding in the older document),
repaired collisions, and case-only edits of a single surviving header are not
reported.

## Diagnostic format and evidence

Each reported finding has:

- `code`: `'new-request-header-case-collision'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `normalizedName`: ASCII lowercase header name
- `headers`: surviving `{ name, origin }` entries sorted by exact `name`, where
  `origin` is `'path'` or `'operation'`
- `evidenceLevel`: `'static_tool'`

Diagnostics are ordered deterministically by path, method order
(`get`, `put`, `post`, `delete`, `options`, `head`, `patch`, `trace`), and
`normalizedName`. Inputs are never mutated. The validator version belongs to
this helper, not the input documents.

`static_tool` is assigned only when both decoded inputs pass the bounded
structural checks above and match the existing offline OpenAPI helper
convention. Package exports, execution, UI and policy remain unchanged.

## Bounds, assumptions, and limits

Each input is limited to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key. Bounds include
unsupported data. Plain JSON objects and dense arrays are expected.

The caller supplies complete decoded documents and is responsible for checking
duplicate JSON object keys that a parser may discard, authenticating execution,
and binding documents to the correct repository and revisions. This helper does
not parse OpenAPI YAML/JSON, resolve `$ref` references, inspect response headers
or parameter values, run external tools, fetch network resources, or prove
provenance, authorization, or live API behavior.
