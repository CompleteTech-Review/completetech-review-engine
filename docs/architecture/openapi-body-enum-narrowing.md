# Offline OpenAPI request body enum narrowing

`compareOpenApiBodyEnumNarrowing` compares two caller-decoded JSON values and
reports string enum values removed from shared top-level `application/json`
request body properties on retained operations. It follows the bounded document
conventions of `compareOpenApiRequestMediaLoss`.

It is a narrow internal comparator, not a complete OpenAPI validator or
compatibility verdict. `complete` means only that supported inline string enum
sets on shared top-level `application/json` request body properties were
compared within the documented subset; an empty result never establishes API
compatibility. `inconclusive` emits one fixed code and suppresses all narrowing
diagnostics when either document is unsupported, incomplete or ambiguous.
Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters), optional `responses` and
optional inline `requestBody`.

Inline request bodies contain only optional string `description`, optional
boolean `required` and required plain object `content`. Request body `$ref` and
unsupported fields are `inconclusive`; references are never resolved.

Request body `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. `application/json` is matched
case-insensitively. Each media value must be a plain object containing only
optional `schema`, `example`, `examples` and `encoding`; `schema`, `examples`
and `encoding` must be plain objects when present.

When `application/json` is present, its `schema` must be an inline plain object
with `type: 'object'`, plain object `properties`, optional unique string array
`required` and optional boolean `additionalProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`), `$ref`, non-object schemas, object-valued
`additionalProperties` and missing schemas are `inconclusive`.

For each top-level property schema:

- `$ref` and composition keywords (`oneOf`, `anyOf`, `allOf`, `not`) are
  `inconclusive`.
- Schemas with `enum` must be inline plain objects containing only
  `type: 'string'` and `enum`, where `enum` is a non-empty array of unique
  strings. Duplicate values, non-string values, empty enums, missing `type` and
  extra keywords such as `nullable` are `inconclusive`.
- Inline schemas without `$ref`, composition keywords or `enum` are accepted as
  non-enum properties and skipped during enum comparison.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, never by `operationId`, so
separate methods on the same path with the same property name are compared
independently. Comparison runs only when both retained operations have an
inline `application/json` request body and the property has an explicit inline
string enum on both sides.

For each shared property where values were removed in the second document, the
helper emits:

- `code`: `'narrowed-request-body-enum'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `property`: exact top-level property name
- `removedValues`: sorted unique array of removed string values
- `evidenceLevel`: `'static_tool'`

Widening, unchanged sets and pure enum order changes produce no diagnostics.
When a property both removes and adds values, only the removals are reported.
Removed operations, missing request bodies, non-JSON request bodies, property
presence changes, required fields and response enums produce no diagnostics here.
Output order is deterministic by code-unit order on path, method order, property
and value. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests or compatibility checks ran.

## Bounds and non-goals

Both decoded inputs, including uninterpreted content, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. Error and diagnostic outputs never echo unsupported data, descriptions
or examples.

This helper does not parse files, resolve references, fetch network resources,
modify sandbox execution, or integrate with shared exports, manifests, CI or
UI. The caller must supply trustworthy complete decoded documents, detect
duplicate JSON keys lost during parsing, authenticate execution and bind both
documents to the correct repository and revisions.
