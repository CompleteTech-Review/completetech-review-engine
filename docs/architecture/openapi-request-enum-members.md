# Offline OpenAPI request array item enum narrowing

`compareOpenApiRequestEnumMembers` compares two caller-decoded JSON values and
reports narrowing of allowed string values on the items of retained top-level
`application/json` request array properties. It follows the bounded document
and evidence conventions of `compareOpenApiBodyEnumNarrowing`.

It is a narrow internal comparator, not a complete OpenAPI validator or
compatibility verdict. `complete` means only that supported inline string item
domains on retained array properties were compared within the documented
subset; an empty result never establishes API compatibility. `inconclusive`
emits one fixed code and suppresses all narrowing diagnostics when either
document is unsupported, incomplete or ambiguous. Invalid, cyclic, non-JSON or
oversized graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.1.x` only), `paths` and optional plain object
`info`. OpenAPI `3.0.x`, `2.0` and other versions return `inconclusive`. Path
keys begin with `/` and contain only ASCII letters, digits and
`_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys (`get`, `put`, `post`, `delete`, `options`,
`head`, `patch`, `trace`). Operations contain only optional array `parameters`,
optional string `operationId` (at most 128 characters), optional `responses` and
optional inline `requestBody`.

Inline request bodies contain only optional string `description`, optional
boolean `required` and required plain object `content`. Request body `$ref` and
unsupported fields return `inconclusive`; references are never resolved.

Request body `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case return `inconclusive`. `application/json` is matched
case-insensitively. Each media value must be a plain object containing only
optional `schema`, `example`, `examples` and `encoding`; `schema`, `examples`
and `encoding` must be plain objects when present.

When `application/json` is present, its `schema` must be an inline plain object
with `type: 'object'`, plain object `properties`, optional unique string array
`required` and optional boolean `additionalProperties`. Composition keywords
(`oneOf`, `anyOf`, `allOf`, `not`), `$ref`, non-object schemas, object-valued
`additionalProperties` and missing schemas return `inconclusive`.

For each top-level property schema:

- `$ref`, composition keywords (`oneOf`, `anyOf`, `allOf`, `not`),
  `prefixItems` (tuple schemas) and array-valued `type` return `inconclusive`.
- Array properties (`type: 'array'`) must be inline plain objects containing
  only `type`, required plain-object `items`, and optional `minItems`,
  `maxItems` (non-negative safe integers) and `uniqueItems` (boolean). Tuple
  `items` arrays and missing `items` return `inconclusive`. Array length
  keywords are accepted and ignored.
- Array `items` must be an inline plain object with `type: 'string'` and no
  `$ref` or composition keywords.
  - With `enum`, only `type` and `enum` are allowed, and `enum` must be a
    non-empty array of unique strings (finite domain).
  - Without `enum`, only `type` is allowed (unrestricted string domain).
    Additional keywords such as `format`, `pattern`, `minLength` or `maxLength`
    return `inconclusive`.
- Non-array inline schemas without `$ref`, composition keywords, `prefixItems`,
  array-valued `type` or `items` are skipped (scalar enums are left alone).

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)` pair, never by `operationId`, so
matching property names on different verbs or operations sharing an
`operationId` are compared independently. Comparison runs only when both
retained operations have an inline `application/json` request body and the
property is a supported homogeneous string array on both sides.

String item membership is compared as case-sensitive sets:

- **Finite to finite with removed members**: emits
  `code: 'narrowed-request-array-item-enum'`, `path`, `method`, `property`,
  `removedValues` (sorted unique array of removed string values) and
  `evidenceLevel: 'static_tool'`. When a set both removes and adds values, only
  the removals are reported.
- **Unrestricted to finite**: emits
  `code: 'restricted-request-array-item-enum'`, `path`, `method`, `property`
  and `evidenceLevel: 'static_tool'`. No fabricated list of removed values is
  emitted.
- **No diagnostic**: reordered sets, expanded sets, unchanged sets, finite to
  unrestricted widening, unrestricted to unrestricted, removed operations,
  missing request bodies, non-JSON bodies, dropped or added properties, scalar
  sibling changes and array length keyword changes.

Output order is deterministic by code-unit order on path, method order,
property and value. Inputs are not mutated.

The evidence ceiling is `static_tool`. Findings never imply that tests, drills,
load tests or compatibility checks ran.

## Bounds and limitations

Both decoded inputs, including uninterpreted content, are bounded to 20,000
visited values, depth 12, 1,000 keys per object or elements per array and 512
UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. Because `items.enum` elements sit at depth 12, deeper nested
composition or wrapper objects throw `invalid or oversized input` before
schema extraction. Because of those input limits, each `removedValues` array is
bounded to at most 1,000 strings of at most 512 UTF-16 units. Error and
diagnostic outputs never echo unsupported data, descriptions or examples.

Limitations:

- Only OpenAPI `3.1.x` inline schemas are compared; `3.0.x`, `$ref`,
  composition keywords, tuple schemas (`prefixItems` and array `items`),
  non-string or multi-type items, and constrained non-enum item schemas are
  `inconclusive`.
- Scalar enums and array length checks (`minItems`, `maxItems`, `uniqueItems`)
  are intentionally out of scope.
- This helper does not parse files, resolve references, contact services,
  modify sandbox execution, or integrate with shared exports, manifests, CI or
  UI.
- The caller must supply complete decoded documents, detect duplicate JSON keys
  lost during parsing, authenticate execution and bind both documents to the
  correct repository and revisions.
