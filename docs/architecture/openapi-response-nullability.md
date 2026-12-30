# Offline OpenAPI response nullability

`compareOpenApiResponseNullability` is an internal sibling comparator to
`compareOpenApiOperations`, `compareOpenApiResponseEnumExpansions`,
`compareOpenApiSuccessResponses` and `compareOpenApiResponseMedia` in
`@ctr/evidence`. It compares two caller-decoded JSON OpenAPI 3.0 values and
reports retained inline primitive JSON response properties that newly allow
`null` at the same path, method, explicit success status and media type.

`complete` means only that supported inline primitive properties were compared
for nullability widening within the documented OpenAPI 3.0 subset; an empty
result never establishes API compatibility. `inconclusive` emits one fixed code
and suppresses all widening diagnostics when either document is unsupported,
incomplete, ambiguous or outside the OpenAPI 3.0 subset (including OpenAPI 3.1
documents and union types). Invalid, cyclic, non-JSON or oversized graphs throw
the fixed error `invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x`), `paths` and optional plain object `info`.
OpenAPI `3.1.x` documents (including `type: ['string', 'null']` unions) stay
`inconclusive`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters) and required plain object
`responses`.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Inline responses may contain only `description`,
`content`, `headers` and `links`. Only explicit `2xx` success responses are
compared for nullability widening.

Response `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. Canonical matching is lowercase for
`application/json` and `*+json` media types. When a JSON media type is present
on a `2xx` response, its `schema` must be an inline plain object with
`type: 'object'`, plain object `properties`, optional unique string array
`required` and optional boolean `additionalProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`), `$ref`, non-object schemas and object-valued
`additionalProperties` are `inconclusive`.

Each top-level property schema inside a `2xx` JSON response must be an inline
plain object with only `type` (`'string'`, `'number'`, `'integer'` or
`'boolean'`) and optional boolean `nullable`. Non-boolean `nullable` flags,
`$ref`, array type unions, non-primitive types and extra schema keywords such as
`format` are `inconclusive`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, responses match by exact `2xx`
status string, media types match by lowercase canonical token and properties
match by exact top-level property name. A property that moves to another
response status or media type is not cross-compared.

Omission of the `nullable` flag on a present property is distinguished from a
missing property:

- A missing property (removed or newly added) is absent from the property map
  and produces no diagnostic.
- A present property with an omitted `nullable` flag is treated as equivalent to
  `nullable: false` for the supported typed subset.

Type substitutions (for example `string` to `integer`) are excluded even when
`nullable` also becomes `true`. Unchanged `true`, unchanged `false`, omitted to
`false`, `false` to omitted and tightening (`true` to `false` or omitted)
produce no diagnostics.

For each retained property with the same primitive type that widens from `false`
(or omitted) to `true`, the helper emits:

- `code`: `'widened-response-nullability'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit `2xx` HTTP status string
- `mediaType`: lowercase canonical JSON media type
- `property`: exact top-level property name
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, status, media
type and property. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests, tool runs or CI checks executed.

## Bounds and limits

Both decoded inputs, including uninterpreted `headers`, `links`, `example`,
`examples`, `encoding` and non-JSON media objects, are bounded to 20,000 visited
values, depth 12, 1,000 keys per object or elements per array and 512 UTF-16
units per string or key. Plain JSON objects and dense arrays are expected. Error
and diagnostic outputs never echo unsupported data or response examples.

OpenAPI 3.1 type unions, `$ref` resolution, nested properties, composition
keywords, non-`2xx` response bodies, non-JSON media types, type substitutions
and removed properties are out of scope. There is no network access, shared
package export, Spectral/OpenAPI diff execution, manifest wiring, sandbox
execution, CI claim or UI integration. The caller must supply complete decoded
documents, detect duplicate JSON keys lost during parsing, authenticate execution
and bind both documents to the correct repository and revisions.
