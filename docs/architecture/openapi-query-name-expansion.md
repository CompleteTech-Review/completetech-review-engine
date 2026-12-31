# Offline OpenAPI query name expansion collisions

`compareOpenApiQueryNameExpansion` compares two caller-decoded JSON values. It
detects newly introduced query parameter key collisions where an exploded
`form`-style query object parameter emits an explicit property name that is
also declared as a separate scalar query parameter on the same `(path, method)`
operation. This is an internal offline helper in `@ctr/evidence`, not a full
OpenAPI validator or an API compatibility verdict.

`complete` means only that supported query parameters were checked for newly
introduced exploded-object vs. scalar-peer collisions. An empty result does not
establish API compatibility. `inconclusive` emits one fixed code and suppresses
all findings when either document uses unsupported, open, unresolved, or
ambiguous structures. Invalid, cyclic, non-JSON, or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset

Documents must contain `openapi` (`3.0.x` or `3.1.x`) and a plain object `paths`,
with optional plain object `info`. Path keys begin with `/` and contain only
ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional
`parameters` and the eight lowercase HTTP method keys. Operations contain only
optional `parameters`, optional string `operationId` (at most 128 characters),
and optional plain object `responses`.

Parameters are inline plain objects containing `name`, `in`, optional boolean
`required`, optional plain object `schema`, optional string `style`, and
optional boolean `explode`. Supported locations are `query`, `header`, `path`,
and `cookie`. Names use ASCII letters, digits, `_ . -`, start with a letter,
digit or `_`, and are at most 128 characters. Path parameters require
`required: true`. Ignored headers (`Accept`, `Content-Type`, `Authorization`)
are excluded regardless of ASCII case. Duplicate declarations in one parameter
array make the result inconclusive (case-insensitive for headers, case-sensitive
for other locations).

Unresolved `$ref` entries in parameters or nested inside any schema make the
result inconclusive.

For `query` parameters:

- Only `style: 'form'` (or omitted, which defaults to `'form'`) is supported.
- Omitted `explode` defaults to `true`. `explode: false` is supported and does
  not expand object properties into top-level query keys.
- Scalar schemas have `type` in `string`, `number`, `integer`, or `boolean` and
  only simple scalar keywords (`type`, `format`, `enum`, `default`,
  `description`, `nullable`, `minimum`, `maximum`, `minLength`, `maxLength`,
  `pattern`).
- Object schemas must declare `type: 'object'` with an explicit plain object
  `properties` map whose values are scalar schemas, optional `required` listing
  unique declared property names, and optional `additionalProperties: false`.
  Open objects (`additionalProperties: true` or schema) or missing `properties`
  make the result inconclusive.

## Override and collision semantics

Effective operation parameters start from path-level declarations (origin
`'path'`) and apply operation-level declarations (origin `'operation'`) by
`(in, name)` identity. Operation declarations completely replace inherited
parameters with the same identity, including their `schema`, `style`, and
`explode` values. Two operations sharing path parameters are evaluated
independently.

After computing effective parameters for each `(path, method)` operation, only
`query` parameters are compared; same-named `header`, `path`, or `cookie`
parameters do not collide with expanded query keys. An exploded `form`-style
query object emits each explicit property name. If that property name matches a
separate query parameter on the same operation:

- When the peer is a scalar query parameter, a collision is recorded with both
  parameter identities and the colliding key.
- When the peer is not scalar, or when two exploded objects emit the same
  property name, the result is `inconclusive`.

For each operation in the newer document, a collision is reported when that
`(path, method, objectParameter.name, peerParameter.name, key)` collision did
not already exist in the older document. Preexisting and repaired collisions
are not reported. The helper does not guess how any server resolves duplicate
query keys (such as first-wins, last-wins, array collection, or rejection).

## Diagnostic format and evidence

Each reported finding has:

- `code`: `'new-query-name-expansion-collision'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `objectParameter`: `{ name, in: 'query', origin }`
- `peerParameter`: `{ name, in: 'query', origin }`
- `key`: colliding property/parameter name
- `evidenceLevel`: `'static_tool'`

Diagnostics are ordered deterministically by path, method order (`get`, `put`,
`post`, `delete`, `options`, `head`, `patch`, `trace`), `objectParameter.name`,
`peerParameter.name`, and `key`. Inputs are never mutated.

`static_tool` is assigned only when both decoded inputs pass the bounded
structural checks above and match the existing offline OpenAPI helper
convention. Package exports, execution, UI, and policy remain unchanged.

## Bounds, assumptions, and limits

Each input is limited to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected.

The caller supplies complete decoded documents and is responsible for checking
duplicate JSON object keys that a parser may discard, authenticating execution,
and binding documents to the correct repository and revisions. This helper does
not parse OpenAPI YAML/JSON, resolve `$ref` references, run external tools,
fetch network resources, model server duplicate-key precedence, or prove
provenance, authorization, or live API behavior.
