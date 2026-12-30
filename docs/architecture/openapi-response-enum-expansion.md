# Offline OpenAPI response enum expansion

`compareOpenApiResponseEnumExpansions` is an internal sibling comparator to
`compareOpenApiOperations`, `compareOpenApiParameterEnums`,
`compareOpenApiSuccessResponses` and `compareOpenApiResponseMedia` in
`@ctr/evidence`. It compares two caller-decoded JSON values and reports string
enum values added to retained top-level `application/json` response properties
on retained operations and exact response status keys. Added response values may
affect exhaustive clients, so findings report additions and counts without
asserting a client failure.

`complete` means only that supported inline string enum sets were compared
across retained top-level `application/json` properties within the documented
subset; an empty result never establishes API compatibility. `inconclusive`
emits one fixed code and suppresses all expansion diagnostics when either
document is unsupported, incomplete, ambiguous or lacks enum metadata on a
retained property. Invalid, cyclic, non-JSON or oversized graphs throw the
fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters) and required plain object
`responses`.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Inline responses may contain only `description`,
`content`, `headers` and `links`.

Response `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. `application/json` is matched
case-insensitively. When present, its `schema` must be an inline plain object
with `type: 'object'`, plain object `properties`, optional unique string array
`required` and optional boolean `additionalProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`), `$ref`, non-object schemas and object-valued
`additionalProperties` are `inconclusive`.

Each retained top-level property schema must be an inline plain object with only
`type: 'string'` and `enum`, where `enum` is a non-empty array of unique
strings. Missing schemas, absent `enum` metadata, duplicated enum choices,
non-string enum entries, empty enums, `$ref` and extra schema keywords such as
`nullable` are treated as unknown and make the comparison `inconclusive`
whenever that property is retained on both sides.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, responses match by exact status
string (never cross-compared across statuses), and properties match by exact
top-level property name. Removed operations, removed statuses, removed media
types, removed properties and added properties produce no diagnostics here,
leaving removals to their existing checks and parameter enums to
`compareOpenApiParameterEnums`.

For each retained property where values were added in the second document, the
helper emits:

- `code`: `'expanded-response-enum'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `status`: exact three-digit HTTP status string
- `property`: exact top-level property name
- `addedValues`: sorted unique array of added string values
- `addedCount`: number of added string values
- `evidenceLevel`: `'static_tool'`

Narrowed sets, unchanged sets and pure enum order changes produce no
diagnostics. When a property both removes and adds values, only the additions
are reported. Output order is deterministic by code-unit order on path, method,
status, property and value. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests or client compatibility checks ran.

## Bounds and non-goals

Both decoded inputs, including uninterpreted `headers`, `links`, `example`,
`examples`, `encoding` and non-JSON media objects, are bounded to 20,000 visited
values, depth 12, 1,000 keys per object or elements per array and 512 UTF-16
units per string or key. Plain JSON objects and dense arrays are expected. Error
and diagnostic outputs never echo unsupported data or response examples.

There is no network access, reference resolution, Spectral/OpenAPI diff
execution or integration with shared exports, manifests, sandbox execution, CI
or UI. The caller must supply trustworthy complete decoded documents, detect
duplicate JSON keys lost during parsing, authenticate execution and bind both
documents to the correct repository and revisions.
