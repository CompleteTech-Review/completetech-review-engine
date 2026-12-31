# Offline OpenAPI request example numeric bounds

`compareOpenApiRequestExampleBounds` is an internal offline comparator in
`@ctr/evidence`, alongside [request number limits](openapi-request-number-limits.md)
and [response example fit](openapi-response-example-fit.md). It compares two
caller-decoded JSON OpenAPI documents and reports when a retained inline named
`application/json` request example newly violates a direct finite numeric bound
(`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`) on a top-level
object property.

Diagnostics omit example values, bound numbers, summaries and descriptions so
sample contents are never echoed.

`complete` covers only supported inline named examples and direct numeric
bounds within the documented subset; an empty result never establishes full
schema validation or API compatibility. `inconclusive` emits one fixed code and
suppresses all diagnostics when either document is unsupported, incomplete,
ambiguous or uses unsupported composition. Invalid, cyclic, non-JSON or
oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset and dialect rules

Both documents have `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Each document is interpreted using its own OpenAPI dialect:

- In `3.0.x`, `minimum` and `maximum` are finite numbers, and optional
  `exclusiveMinimum` / `exclusiveMaximum` are booleans that require the
  corresponding base bound. Numeric `exclusiveMinimum` / `exclusiveMaximum` in
  `3.0.x` is `inconclusive`.
- In `3.1.x`, `minimum`, `maximum`, `exclusiveMinimum` and `exclusiveMaximum`
  are finite numbers. Boolean exclusive flags, or mixing inclusive and exclusive
  keywords in the same direction on one property, are `inconclusive`.

Operations match by exact `(path, method)`. `requestBody.content` keys must be
bare concrete media type tokens (`type/subtype`) without duplicate case
spellings; `application/json` is matched case-insensitively. The request
`schema` must be an inline plain object with `type: 'object'`, optional plain
object `properties`, optional unique string array `required` and optional
boolean `additionalProperties`. Composition keywords (`allOf`, `anyOf`, `oneOf`,
`not`) and references (`$ref`, `$dynamicRef`) on schemas or properties are
`inconclusive`.

Contradictory bounds (minimum above maximum, or equal bounds where either is
exclusive) and empty integer domains are `inconclusive`; see
[empty integer domains](openapi-empty-integer-domain.md).

Named entries under `examples` with `$ref` or `externalValue` are treated as
unavailable and skipped without fetching or resolving references. Inline example
entries may contain only optional string `summary`, optional string
`description`, and optional plain object `value`.

## Comparison semantics and evidence ceiling

Examples match across revisions by explicit example name. A finding is reported
only when the property is present in `after` with a finite numeric value
matching the property's numeric type (`number` or `integer`) that violates a
direct bound, and was not already invalid in `before`.

- Nonnumeric example values (strings, booleans, `null`, objects, arrays) are
  never coerced and do not produce bound-violation findings.
- Missing properties in `after` produce no finding.
- Preexisting mismatches (already invalid in `before`) produce no finding.
- Renamed, removed and newly added example names are ignored.

Each finding contains:

- `code`: `'invalid-request-example-bound'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `keyword`: `'minimum' | 'maximum' | 'exclusiveMinimum' | 'exclusiveMaximum'`
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, fixed HTTP method
order, example name, property, and lower bound before upper bound. Inputs are
not mutated.

The evidence ceiling is `static_tool` and never implies that runtime tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key. There is no URL or `$ref` resolution, no
general JSON Schema validation, no network access and no integration with
package exports, manifests, execution, UI or policy.
