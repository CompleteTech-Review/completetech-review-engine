# Offline OpenAPI response example lengths

`compareOpenApiResponseExampleLengths` is an internal offline sibling comparator
to `compareOpenApiResponseExampleFit` in `@ctr/evidence`. It compares two
caller-decoded JSON OpenAPI documents and reports when a retained inline named
`application/json` example on a retained success (`2xx`) response newly violates
inline string `minLength` or `maxLength` bounds on a retained top-level response
property.

A finding is reported whether the length bounds changed (for example, narrowed
or newly added) or the example value changed. Diagnostics omit example values,
bound values, summaries and descriptions so sensitive sample contents are never
echoed.

`complete` means only that supported inline named examples and inline string
length bounds were compared within the documented subset; an empty result never
establishes full schema or API compatibility. `inconclusive` emits one fixed
code and suppresses all diagnostics when either document is unsupported,
incomplete, ambiguous, uses unsupported composition, or declares invalid or
contradictory bounds. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters) and
required plain object `responses`.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Only `2xx` success responses are inspected for
`application/json` content and examples.

Response `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. `application/json` is matched
case-insensitively. Its `schema` must be an inline plain object with
`type: 'object'`, plain object `properties`, optional unique string array
`required` and optional boolean `additionalProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`) and `$ref` on schemas or properties are
`inconclusive`.

Each top-level property schema without `minLength` or `maxLength` (and without
composition or `$ref`) is ignored. When either `minLength` or `maxLength` is
present, the property schema must be an inline plain object containing only
`type: 'string'` and optional `minLength` and/or `maxLength` values that are
nonnegative safe integers. If both bounds are present and
`minLength > maxLength`, the input is `inconclusive`.

Named entries under `examples` with `$ref` or `externalValue` are treated as
unavailable and skipped without resolving URLs or references. Inline example
entries may contain only optional string `summary`, optional string
`description`, and optional plain object `value`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, success responses match by exact
`2xx` status string, media type matches `application/json` case-insensitively,
examples match by exact example name, and properties match by exact top-level
property name. String lengths are counted in Unicode code points (supplementary
characters such as emoji count as 1, not 2 UTF-16 code units). Non-string
example values fail checks against bounded string properties.

Renamed examples, removed examples, absent optional fields and preexisting
mismatches (already invalid in `before`) produce no diagnostic. An optional
field absent in `before` and newly added with an invalid value in `after` is
reported.

Each finding contains:

- `code`: `'invalid-response-example-length'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit `2xx` status string
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, status,
example name and property. Inputs are not mutated.

This helper performs no parsing, I/O or provenance verification itself; it
assumes the caller supplies trustworthy decoded documents that already meet
repository provenance requirements before treating findings as `static_tool`
evidence. The evidence ceiling is `static_tool` and never implies that runtime
or client tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

There is no URL or `$ref` resolution, no general JSON Schema validation, no
network access and no integration with package exports, manifests, execution, UI
or policy.
