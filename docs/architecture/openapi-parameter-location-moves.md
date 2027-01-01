# Offline OpenAPI parameter location moves

`compareOpenApiParameterLocationMoves` compares two caller-decoded JSON values
and reports when an existing required `query`, `header`, or `cookie` parameter
on a retained operation is replaced by a required parameter of the same
unambiguous name and scalar shape in a different location. This is a narrow
internal offline comparison, not a complete OpenAPI validator or compatibility
verdict.

`complete` means supported inline scalar parameter declarations were compared
within the documented subset. An empty result does not establish API
compatibility. `inconclusive` emits one fixed code and suppresses all findings
when a document uses unsupported, incomplete, or ambiguous structures. Invalid,
cyclic, non-JSON, or oversized graphs throw `invalid or oversized input`.

## Supported subset

Documents must contain `openapi` (`3.0.x` or `3.1.x`) and a plain object `paths`,
with optional plain object `info`. Path keys begin with `/` and contain only
ASCII letters, digits, `_ . / { } ~ -`. Path items contain only optional array
`parameters` and the eight lowercase HTTP method keys. Operations contain only
optional `parameters`, optional string `operationId` (at most 128 characters),
and optional plain object `responses`. Other fields make the result
inconclusive.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required`, and optional plain object `schema`. Locations `query`,
`header`, `path`, and `cookie` are accepted; `path` parameters require
`required: true` and are excluded as move endpoints. Names match
`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Duplicate `(name, location)` pairs within
one parameter list are inconclusive. `Accept`, `Content-Type`, and
`Authorization` headers are ignored regardless of case.

A supported schema is an inline plain object containing only one `type` field
with value `string`, `number`, `integer`, or `boolean`. References (`$ref`),
missing schemas or types, arrays, objects, type unions, and extra schema
keywords make the comparison inconclusive on retained operations.

## Comparison semantics and evidence

Operations pair strictly by exact `(path, method)`, never by `operationId`.
Removed and added operations produce no diagnostics. Path-level parameters are
inherited by each operation and overridden by operation-level parameters with
the same `(location, identity)` key.

Header names are matched case-insensitively; `query`, `cookie`, and `path` names
are matched case-sensitively. When comparing across locations, matching is
case-insensitive if either side is a `header`, and case-sensitive between
`query` and `cookie`.

A `parameter-location-moved` diagnostic is emitted only when:

- a former required `query`, `header`, or `cookie` parameter is absent in the
  newer effective declaration for the same operation,
- exactly one newly added `query`, `header`, or `cookie` parameter in a
  different location matches its name,
- that replacement parameter is also `required: true` and has the exact same
  scalar `type`, and
- no other parameter or retained alias in either document matches the name.

Each diagnostic contains:

- `code`: `'parameter-location-moved'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, from, to }`, where `name` preserves the spelling from
  the newer document and `from`/`to` are `'query' | 'header' | 'cookie'`
- `evidenceLevel`: `'static_tool'`

Diagnostics are ordered deterministically by path, method, location, and
parameter identity. Inputs are not mutated.

## Bounds and non-goals

Each input is bounded to 20,000 visited values, depth 12, 1,000 keys per object
or elements per array, and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Errors and
diagnostics do not echo unsupported input data.

The comparator is internal (not exported from `@ctr/evidence`'s package entry
point), performs no network access or reference resolution, and excludes sandbox
execution, policy changes, manifest changes, CI wiring, UI integration, and live
system access. Callers are responsible for complete decoded documents and for
detecting duplicate JSON object keys that a parser may drop.
