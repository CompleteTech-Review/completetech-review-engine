# Offline OpenAPI optional query parameter defaults

`compareOpenApiParameterDefaults` is an internal helper in `@ctr/evidence` and
a sibling comparator to `compareOpenApiParameterEnums`. It compares two
caller-decoded JSON values and reports explicit default additions, removals and
changes on optional query parameters belonging to operations retained in both
documents. It is a narrow offline component interpretation of issue #509, not a
complete OpenAPI validator, runtime predictor or compatibility verdict.

`complete` means only that supported inline primitive schemas on retained
optional query parameters were compared across matched `(path, method)` pairs
within the documented subset; an empty result never establishes API
compatibility. `inconclusive` emits a fixed code and suppresses all default
change diagnostics when either document is unsupported, incomplete, ambiguous,
or contains incompatible or unknown schemas on a retained optional query
parameter. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset and identity

Input shape, bounds and identity follow `openapi-parameter-enums`:

- Documents are plain JSON objects with `openapi` (`3.0.x` or `3.1.x`), `paths`
  and optional plain object `info`.
- Path keys begin with `/` and contain only ASCII letters, digits,
  `_ . / { } ~ -`.
- Path items contain only optional array `parameters` and the eight lowercase
  OpenAPI method keys (`get`, `put`, `post`, `delete`, `options`, `head`,
  `patch`, `trace`).
- Operations contain only optional array `parameters`, optional string
  `operationId` (at most 128 characters) and optional plain object `responses`.
- Parameters are inline plain objects containing only `name`, `in`, optional
  boolean `required` and optional plain object `schema`. Locations are `query`,
  `header`, `path` or `cookie`. Names match
  `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters require
  `required: true`.
- Duplicate `(name, location)` pairs in a single list return `inconclusive`.
  Operation parameters replace inherited path-level parameters with the same
  `(name, location)`. Header names ignore case for duplicate detection and
  overrides; `query`, `path` and `cookie` names are case-sensitive. Reserved
  headers (`Accept`, `Content-Type`, `Authorization`) are ignored regardless of
  case at both levels while same-name query parameters are still compared.

## Default extraction and comparison semantics

Only retained operations matched by exact `(path, method)` pair (never
`operationId`) and retained query parameters (`in: 'query'`) are compared.
Added or removed operations, unrelated methods, added or removed parameters,
non-query parameters and query parameters that are `required: true` on both
sides produce no diagnostics. If a retained query parameter transitions between
optional (`required` omitted or `false`) and required (`required: true`), the
comparison returns `inconclusive`.

For each retained optional query parameter, the schema must be an inline plain
object containing only `type` and optional `default`, where `type` is one of
`'string'`, `'number'`, `'integer'` or `'boolean'`. Both sides must declare the
exact same primitive type (for example, `integer` vs `number` is
`inconclusive`). Presence of `default` is tested with `Object.hasOwn`, so an
explicit `false`, `0` or `''` is distinguished from a missing `default`. Values
must match the declared primitive type (`Number.isFinite` for `number`,
`Number.isInteger` for `integer`); `null`, references (`$ref`), composition
(`allOf`, `anyOf`, `oneOf`, `not`), `enum`, `nullable` and other keywords
return `inconclusive`. Explicit `undefined` values are rejected by the JSON
input bound. Negative zero (`-0`) is normalized to `0` for numeric comparison.

Changes emit:

- `code`: `'changed-parameter-default'`
- `change`: `'added' | 'removed' | 'changed'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in: 'query' }`
- `type`: matched primitive type
- `evidenceLevel`: `'static_tool'`

Example/default values are never copied into diagnostics. Findings are emitted
in deterministic code-unit order by path, method and parameter identity. Inputs
are not mutated. The validator version belongs to this helper, not to either
input document.

## Bounds and limits

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo unsupported data or example values.

Conclusions are limited to static contract changes within this subset. This
helper does not predict server behavior, load specifications, resolve external
or internal references, access the network or integrate with Spectral, OpenAPI
diff, the sandbox, manifests, shared exports, CI, UI or live systems.
