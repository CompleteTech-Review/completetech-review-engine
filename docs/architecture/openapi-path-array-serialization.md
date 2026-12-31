# Offline OpenAPI path array serialization comparison

`compareOpenApiPathArraySerialization` is an internal, offline comparator in
`@ctr/evidence`. It extends APIShield's serialization coverage beyond the query
arrays in `openapi-parameter-serialization` by comparing effective `style` and
`explode` encoding for retained inline path array parameters on matched
`(path, method)` operations. It is a narrow static component supporting issue
#509, not a full OpenAPI validator, request executor or client compatibility
check.

`complete` means only that supported inline path array serialization settings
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
optional plain object `responses`. Reference objects (`$ref`, internal or
external), `content`, extensions and extra fields at the supported levels
produce `inconclusive`.

Parameters are inline plain objects containing only `name`, `in`, optional
boolean `required`, optional plain object `schema`, optional string `style` and
optional boolean `explode`. Locations are `query`, `header`, `path` or `cookie`.
Names match `^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`. Path parameters require
`required: true`. Duplicate `(name, location)` pairs in a single list return
`inconclusive`. Operation-level declarations override inherited path-level
parameters with the same name and location. Duplicate detection, overrides and
matching ignore case for header names only; `query`, `path` and `cookie` names
are case-sensitive. Reserved headers (`Accept`, `Content-Type`,
`Authorization`) are ignored regardless of case at both levels.

## Serialization resolution and comparison semantics

Effective serialization is resolved only for `in: 'path'` parameters whose
`schema` is an inline plain object containing only `type: 'array'` and `items`,
where `items` is an inline plain object containing only `type` set to a
primitive JSON type (`string`, `number`, `integer` or `boolean`).

- Omitted `style` defaults to `'simple'`.
- Supported styles are `'simple'`, `'label'` and `'matrix'`.
- Omitted `explode` defaults to `false` for all three path styles.
- Implicit defaults are normalized identically to their explicit equivalents.
- For `'simple'` arrays, `explode: true` and `explode: false` produce identical
  encoding and are treated as equivalent (no diagnostic emitted).
- For `'label'` arrays, changing `explode` changes the separator (comma vs. dot)
  and is reported.
- For `'matrix'` arrays, changing `explode` changes single comma-separated vs.
  repeated keys and is reported.
- Unsupported styles (such as `'form'`, `'spaceDelimited'`, `'pipeDelimited'` or
  `'deepObject'`), non-path retained parameters, missing schemas, non-array or
  nested-array schemas, `$ref` objects and extra schema keywords return
  `inconclusive`.

Operations match by exact `(path, method)` pair, never `operationId`. Removed
operations, added operations, dropped parameters and added parameters emit no
diagnostics. When a retained parameter's effective array encoding differs
between the two documents, the helper emits:

- `code`: `'changed-path-array-serialization'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in: 'path' }` using the new document's spelling
- `before`: `{ style, explode }` (preserving resolved OpenAPI values)
- `after`: `{ style, explode }` (preserving resolved OpenAPI values)
- `evidenceLevel`: `'static_tool'`

Diagnostics report only the affected parameter and operation; no request
samples or example values are invented. Diagnostics are emitted in deterministic
code-unit order by path, method and parameter identity. Inputs are never
mutated. The validator version belongs to this helper, not to either input
document.

## Bounds and limits

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo unsupported or sensitive data.

This helper does not validate that path parameter names appear as `{name}`
template placeholders in the path key. It performs no network access, request
execution, external reference resolution, Spectral or OpenAPI diff execution,
or shared package export. It does not integrate with the sandbox, manifest, CI,
UI or live systems. The caller must supply trustworthy, complete decoded
documents, detect duplicate JSON keys lost during parsing, and bind both
documents to the intended repository revisions.
