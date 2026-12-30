# Offline OpenAPI response pattern loss

`compareOpenApiResponsePatternLoss` is an internal sibling comparator to
`compareOpenApiResponseNullability`, `compareOpenApiResponseNumberBounds`,
`compareOpenApiResponseEnumExpansions`, `compareOpenApiSuccessResponses` and
`compareOpenApiResponseMedia` in `@ctr/evidence`. It compares two
caller-decoded JSON OpenAPI 3.0 values and reports retained inline JSON response
string properties that lose or change an explicit `pattern` constraint at the
same path, method, explicit success status and media type.

`complete` means only that supported inline properties were compared for
declared `pattern` removal or text change within the documented OpenAPI 3.0
subset; an empty result never establishes API compatibility. `inconclusive`
emits one fixed code and suppresses all pattern diagnostics when either document
is unsupported, incomplete, ambiguous or outside the OpenAPI 3.0 subset, or when
diagnostics would exceed the output cap. Invalid, cyclic, non-JSON or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x`), `paths` and optional plain object `info`.
OpenAPI `3.1.x` documents stay `inconclusive`. Path keys begin with `/` and
contain only ASCII letters, digits and `_ . / { } ~ -`. Path items contain only
optional array `parameters` and the eight lowercase HTTP method keys (`get`,
`put`, `post`, `delete`, `options`, `head`, `patch`, `trace`). Operations
contain only optional array `parameters`, optional string `operationId` (at most
128 characters) and required plain object `responses`. Operations containing
`requestBody` stay `inconclusive`; request constraints are left to existing
checks.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Inline responses may contain only `description`,
`content`, `headers` and `links`. Only explicit `2xx` success responses are
compared for pattern loss.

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
plain object with `type` equal to `'string'`, `'number'`, `'integer'` or
`'boolean'`, optional boolean `nullable`, and (for `'string'` only) optional
non-empty string `pattern`. Empty or non-string `pattern` values, `pattern` on
non-string types, non-boolean `nullable` flags, `$ref`, array type unions,
non-primitive types and extra schema keywords such as `format`, `minLength` or
`enum` are `inconclusive`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, responses match by exact `2xx`
status string, media types match by lowercase canonical token and properties
match by exact top-level property name. A property that moves to another path,
method, response status or media type is not cross-compared.

Pattern strings are compared strictly by exact string equality and are never
compiled or executed as regular expressions. Unparseable or potentially
expensive expressions are therefore handled safely as opaque text.

- When a retained `string` property has an explicit `pattern` in `before` and
  omits `pattern` in `after`, the helper emits `removed-response-pattern`.
- When a retained `string` property has an explicit `pattern` in `before` and a
  different `pattern` string in `after`, the helper emits
  `changed-response-pattern`. Changed pattern text is kept distinct from proven
  removal because equivalence or subsumption is not evaluated.
- Unchanged patterns, newly added patterns, properties without a base pattern,
  removed or added properties, and type substitutions (for example `string` to
  `integer`) produce no diagnostics.

Diagnostic fields match the `openapi-response-nullability` location identity:

- `code`: `'removed-response-pattern'` or `'changed-response-pattern'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit `2xx` HTTP status string
- `mediaType`: lowercase canonical JSON media type
- `property`: exact top-level property name
- `beforePattern`: exact base `pattern` string
- `afterPattern`: exact updated `pattern` string (only for
  `changed-response-pattern`)
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, status, media
type and property (with methods in the fixed list order). Inputs are not
mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests, tool runs or CI checks executed.

## Bounds and limits

Both decoded inputs, including uninterpreted `headers`, `links`, `example`,
`examples`, `encoding` and non-JSON media objects, are bounded to 20,000 visited
values, depth 12, 1,000 keys per object or elements per array and 512 UTF-16
units per string or key. Plain JSON objects and dense arrays are expected.
Output is bounded to 1,000 diagnostics; exceeding that cap returns
`inconclusive` instead of truncating findings. Error and diagnostic outputs
never echo unsupported data, descriptions or response examples.

OpenAPI 3.1 schemas, `$ref` resolution, nested properties, composition
keywords, request constraints, non-`2xx` response bodies, non-JSON media types,
regex equivalence or execution, type substitutions and removed properties are
out of scope. There is no network access, shared package export,
Spectral/OpenAPI diff execution, manifest wiring, sandbox execution, CI claim or
UI integration. The caller must supply complete decoded documents, detect
duplicate JSON keys lost during parsing, authenticate execution and bind both
documents to the correct repository and revisions.
