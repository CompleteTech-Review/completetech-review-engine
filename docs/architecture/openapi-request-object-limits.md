# Offline OpenAPI request object limits

`compareOpenApiRequestObjectLimits` compares two caller-decoded JSON values
and reports tightened inline `minProperties` and `maxProperties` bounds on
shared request object schemas, including nested object properties. It follows
the bounded document conventions of `compareOpenApiRequestMediaLoss` and
`compareOpenApiBodyEnumNarrowing`.

It is a narrow internal comparator, not a complete OpenAPI validator or
compatibility verdict. `complete` covers only the documented subset; an empty
result never establishes API compatibility. `inconclusive` emits one fixed code
and suppresses all bound diagnostics when either document is unsupported,
incomplete, contradictory or ambiguous. Invalid, cyclic, non-JSON or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters), optional plain object
`responses` and optional inline `requestBody`.

Inline request bodies contain only optional string `description`, optional
boolean `required` and required plain object `content`. Request body `$ref` and
unsupported fields are `inconclusive`; references are never resolved.

Request body `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. Media types are canonicalized to
lowercase and compared independently. Each media value must be a plain object
containing only optional `schema`, `example`, `examples` and `encoding`;
`schema`, `examples` and `encoding` must be plain objects when present. Media
entries without `schema` have no object bounds to compare.

Object schemas must be inline plain objects with `type: 'object'` and may
contain only `type`, `properties`, `required`, `additionalProperties`,
`minProperties` and `maxProperties`:

- `minProperties` and `maxProperties` must be nonnegative safe integers (zero is
  allowed). Non-integer, negative, unsafe, non-numeric or `null` values are
  `inconclusive`.
- Contradictory bounds (`minProperties > maxProperties`) on either side or at
  any nested property path are `inconclusive`.
- `required`, when present, must be an array of unique strings.
- `additionalProperties`, when present, must be a boolean; object-valued
  `additionalProperties` is `inconclusive`.
- `properties`, when present, must be a plain object whose entries are inspected
  recursively with exact property-name path segments.
- `$ref` and composition keywords (`oneOf`, `anyOf`, `allOf`, `not`) anywhere in
  a visited schema are `inconclusive`.
- Extra object schema keywords (such as `patternProperties` or `nullable`) and
  object keywords (`properties`, `minProperties`, `maxProperties`,
  `additionalProperties`) without `type: 'object'` are `inconclusive`.
- Inline non-object leaf schemas without `$ref`, composition keywords or object
  keywords are accepted and skipped.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, never by `operationId`.
Request media types match independently by canonical lowercase media type
token. Nested object schemas match by exact `propertyPath` segment array (so
identical property names under different parents and names containing `.` or `/`
remain distinct; `[]` denotes the root request object).

For each shared `(path, method, mediaType, propertyPath)`:

- `minProperties` is tightened when the after value is defined and either the
  before value was absent (`before: null`) or `after > before` (including newly
  introduced `0`).
- `maxProperties` is tightened when the after value is defined and either the
  before value was absent (`before: null`) or `after < before` (including newly
  introduced `0` or lowering to `0`).

Each tightened bound emits:

- `code`: `'tightened-request-object-limit'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: canonical lowercase media type
- `propertyPath`: exact array of nested property keys (`[]` at root)
- `keyword`: `'minProperties'` or `'maxProperties'`
- `before`: previous nonnegative integer or `null` if newly introduced
- `after`: new nonnegative integer
- `evidenceLevel`: `'static_tool'`

Relaxation (lowering `minProperties`, raising `maxProperties`, or removing a
bound), unchanged bounds and widened intervals produce no diagnostics.
Removing or adding an entire operation, request body, media type or nested
property is not reported as a bound change.

Diagnostics are ordered deterministically by code-unit order on `path`, HTTP
method list order on `method`, code-unit order on `mediaType`, lexicographic
code-unit order on `propertyPath` segments, and `minProperties` before
`maxProperties`. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never echo example bodies or
descriptions and never imply that tests, drills, load tests or broad
compatibility checks ran.

## Bounds and non-goals

Both decoded inputs, including uninterpreted content such as `example` and
`examples`, are bounded to 20,000 visited values, depth 12, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key. Plain JSON
objects and dense arrays are expected. Error and diagnostic outputs never echo
unsupported data, descriptions or example bodies.

This helper is internal to `@ctr/evidence` and is not added to shared exports,
manifests, CI or UI. It does not parse files, resolve references, fetch network
resources, run Spectral or OpenAPI diff, or integrate with sandbox execution.
The caller must supply trustworthy complete decoded documents, detect duplicate
JSON keys lost during parsing, authenticate execution and bind both documents
to the correct repository and revisions.
