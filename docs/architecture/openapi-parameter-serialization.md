# Offline OpenAPI parameter serialization comparison

`compareOpenApiParameterSerialization` is an internal, offline comparator in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports changes
in the effective `style` and `explode` settings of retained inline query array
parameters on matched `(path, method)` operations. It is a narrow static
component supporting issue #509, not a full OpenAPI validator, request
executor or client compatibility check.

`complete` means only that supported inline query array serialization settings
were compared across retained parameters on matched `(path, method)` pairs
within the documented subset; an empty result never establishes client or API
compatibility. `inconclusive` emits a fixed code and suppresses all change
diagnostics when either document is unsupported, incomplete, ambiguous or has a
retained parameter whose encoding cannot be determined. Invalid, cyclic,
non-JSON or oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset and input assumptions

The supported document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional
plain object `info`. Path keys begin with `/` and contain only ASCII letters,
digits, `_ . / { } ~ -`. Path items contain only optional array `parameters` and
the eight lowercase OpenAPI method keys (`get`, `put`, `post`, `delete`,
`options`, `head`, `patch`, `trace`). Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters) and
optional plain object `responses`. Reference objects (`$ref`), `content`,
extensions and extra fields at the supported levels produce `inconclusive`.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required`, optional plain object `schema`, optional string `style` and
optional boolean `explode`. Locations are `query`, `header`, `path` or `cookie`.
Names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters require
`required: true`. Duplicate `(name, location)` pairs in a single list return
`inconclusive`. Operation-level declarations override inherited path-level
parameters with the same name and location. Duplicate detection, overrides and
matching ignore case for header names only; `query`, `path` and `cookie` names
are case-sensitive. Reserved headers (`Accept`, `Content-Type`,
`Authorization`) are ignored regardless of case at both levels, while same-name
query parameters are still compared.

## Serialization resolution and comparison semantics

Effective serialization is resolved only for `in: 'query'` parameters whose
`schema` is an inline plain object containing only `type: 'array'` and `items`,
where `items` is an inline plain object containing only `type` set to a
primitive JSON type (`string`, `number`, `integer` or `boolean`).

- Omitted `style` defaults to `'form'`.
- Supported styles are `'form'`, `'spaceDelimited'` and `'pipeDelimited'`.
- Omitted `explode` defaults to `true` when effective `style` is `'form'` and
  `false` for `'spaceDelimited'` and `'pipeDelimited'`.
- Implicit defaults are normalized identically to their explicit equivalents.
- `'spaceDelimited'` and `'pipeDelimited'` with `explode: true` return
  `inconclusive` because their encoding is outside this subset.
- Unsupported styles (such as `'deepObject'`, `'simple'`, `'label'` or
  `'matrix'`), non-query retained parameters, missing schemas, non-array
  schemas, `$ref` objects and extra schema keywords return `inconclusive`.

Operations match by exact `(path, method)` pair, never `operationId`. Removed
operations, added operations, dropped parameters and added parameters emit no
diagnostics. When a retained parameter's effective `style` or `explode` differs
between the two documents, the helper emits:

- `code`: `'changed-parameter-serialization'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in: 'query' }` using the new document's spelling
- `before`: `{ style, explode }`
- `after`: `{ style, explode }`
- `evidenceLevel`: `'static_tool'`

Diagnostics are emitted in deterministic code-unit order by path, method and
parameter identity. Inputs are never mutated. The validator version belongs to
this helper, not to either input document.

## Bounds and limits

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo unsupported or sensitive data.

This helper performs no network access, request execution, external reference
resolution, Spectral or OpenAPI diff execution, or shared package export. It
does not integrate with the sandbox, manifest, CI, UI or live systems. The
caller must supply trustworthy, complete decoded documents, detect duplicate
JSON keys lost during parsing, and bind both documents to the intended
repository revisions.
