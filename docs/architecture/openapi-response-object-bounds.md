# Offline OpenAPI response object bounds

`compareOpenApiResponseObjectBounds` is an internal sibling comparator to
`compareOpenApiResponseMedia` and `compareOpenApiResponseEnumExpansions` in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports
relaxed `minProperties` and `maxProperties` guarantees on explicit JSON object
schemas in response bodies of retained operations, exact HTTP status codes and
canonical JSON media types.

`complete` means only that supported inline object bounds were compared within
the documented subset; an empty result never establishes API compatibility.
`inconclusive` emits one fixed code and suppresses all bound diagnostics when
either document is unsupported, incomplete, ambiguous or contains conflicting
bounds. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Paths, operations, explicit three-digit HTTP status keys
(`^[1-5][0-9]{2}$`) and response `content` media type keys follow the same
bounded subset as [the response media delta](openapi-response-media-delta.md).
Default responses, ranges (`2XX`), `$ref`, extensions, malformed status keys,
wildcards, media type parameters and duplicate media type spellings differing
only by case are `inconclusive`.

JSON media types are `application/json` and bare concrete `*+json` media types,
matched case-insensitively and emitted in lowercase. Non-JSON media types such
as `text/plain` or `application/xml` are validated as bounded media objects and
skipped for object bound comparison. When a JSON media entry is present, its
`schema` must be an inline plain object.

Object schemas (`type: 'object'`) may contain only `type`, `properties`,
`required`, `additionalProperties`, `minProperties` and `maxProperties`.
`required` must be a unique string array when present, `additionalProperties`
must be a boolean when present, and `minProperties` and `maxProperties` must be
non-negative safe integers when present. An omitted `minProperties` defaults to
`0`. An omitted `maxProperties` is represented as `null` (unbounded) and kept
distinct from `0`. When `maxProperties` is present and less than the effective
`minProperties`, the bounds conflict and the comparison is `inconclusive`.

Nested object schemas under `properties` are traversed recursively with
explicit `objectPath` arrays (`[]` for the root schema, `['meta']` for a nested
property). Scalar leaf schemas (`string`, `number`, `integer`, `boolean`,
`null`) may contain only `type`, `enum`, `format`, `description` and `title`
and must not carry `minProperties` or `maxProperties`. Composition keywords
(`allOf`, `anyOf`, `oneOf`, `not`), `$ref`, `array` schemas, object-valued
`additionalProperties` and extra unsupported schema keywords are
`inconclusive`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, responses match by exact
three-digit status string, JSON media types match case-insensitively and object
schemas match by exact `objectPath`. Removed or added operations, statuses,
media types and object paths produce no diagnostics here; missing response and
media detection remain in their dedicated comparators.

For each retained object path where `minProperties` decreased, `maxProperties`
increased, or `maxProperties` was removed, the helper emits:

- `code`: `'relaxed-response-object-bounds'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit HTTP status string
- `mediaType`: canonical lowercase JSON media type
- `objectPath`: exact array of property names from the root schema
- `reasons`: sorted subset of `'lowered-min-properties'`,
  `'raised-max-properties'` and `'removed-max-properties'`
- `before`: `{ minProperties: number, maxProperties: number | null }`
- `after`: `{ minProperties: number, maxProperties: number | null }`
- `evidenceLevel`: `'static_tool'`

Narrowing-only changes (including adding `maxProperties: 0` where previously
absent) and unchanged bounds produce no diagnostics. Output order is
deterministic by code-unit order on path, method order, status, media type,
object path and reason. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests or runtime contract checks ran.

## Bounds and non-goals

Both decoded inputs, including uninterpreted `headers`, `links`, `example`,
`examples`, `encoding` and non-JSON media objects, are bounded to 20,000 visited
values, depth 12, 1,000 keys per object or elements per array and 512 UTF-16
units per string or key. Plain JSON objects and dense arrays are expected. Error
and diagnostic outputs never echo unsupported data or response examples.

There is no network access, reference resolution, Spectral/OpenAPI diff
execution, shared export change, manifest change, sandbox execution, CI wiring
or UI change. The caller must supply trustworthy complete decoded documents,
detect duplicate JSON keys lost during parsing, authenticate execution and bind
both documents to the correct repository and revisions.
