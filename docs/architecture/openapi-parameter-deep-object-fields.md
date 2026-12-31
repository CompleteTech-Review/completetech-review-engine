# Offline OpenAPI deepObject query parameter field comparison

`compareOpenApiParameterDeepObjectFields` is an internal, offline comparator in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports newly
mandatory direct object members on retained `deepObject` query parameters across
matched `(path, method)` operations. It is a narrow static component supporting
issue #509, not a full OpenAPI validator, request executor or client
compatibility check.

`complete` means only that supported inline `deepObject` query parameter object
schemas were compared across matched `(path, method)` pairs within the
documented subset; an empty result never establishes client or API
compatibility. `inconclusive` emits a fixed code and suppresses all change
diagnostics when either document is unsupported, incomplete, ambiguous, contains
unresolved references, or declares a `deepObject` parameter whose object members
cannot be determined. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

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

## Serialization and comparison semantics

Only parameters with `in: 'query'`, `style: 'deepObject'`, and `explode` either
`true` or omitted are inspected for object member changes. Setting
`style: 'deepObject'` on a non-query location or with `explode: false` returns
`inconclusive`. Non-`deepObject` parameters (such as header parameters sharing a
query parameter's name) are preserved for identity resolution without blocking
comparison.

For each `deepObject` query parameter, `schema` must be an inline plain object
containing only `type: 'object'`, optional plain object `properties` and
optional array `required`:

- Each declared entry in `properties` must be a plain object with no nested
  `$ref` keys.
- `required`, when present, must be an array of unique strings, and every entry
  must name a key declared in `properties`. Missing `properties` with a
  non-empty `required` list, undeclared required keys or duplicate entries
  return `inconclusive`.
- Reordered `required` arrays are treated as equivalent sets.

Operations match by exact `(path, method)` pair, never `operationId`. Removed
operations, added operations, dropped parameters, added parameters and newly
added optional sibling properties emit no diagnostics. When a direct object
member moves from optional to required on a retained `deepObject` query
parameter—even when the parameter itself remains optional—the helper emits:

- `code`: `'new-required-deep-object-field'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `parameter`: `{ name, in: 'query' }`
- `field`: newly mandatory direct member name
- `evidenceLevel`: `'static_tool'`

Diagnostics never claim that the entire query parameter became mandatory. They
are emitted in deterministic code-unit order by path, method, parameter identity
and field name. Inputs are never mutated. The validator version belongs to this
helper, not to either input document.

## Bounds and limits

Each document is bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key, including
unsupported data. Plain JSON objects and dense arrays are expected. Error and
diagnostic outputs never echo unsupported or sensitive data.

This helper performs no network access, request execution, external reference
resolution, nested member diffing, Spectral or OpenAPI diff execution, or shared
package export. It does not integrate with the sandbox, manifest, CI, UI or live
systems. The caller must supply trustworthy, complete decoded documents, detect
duplicate JSON keys lost during parsing, and bind both documents to the intended
repository revisions.
