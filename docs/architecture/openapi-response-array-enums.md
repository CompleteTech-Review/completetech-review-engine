# Offline OpenAPI response array item enums

`compareOpenApiResponseArrayEnums` is an internal sibling comparator to
`compareOpenApiResponseEnumExpansions` in `@ctr/evidence`. It compares two
caller-decoded JSON OpenAPI documents and reports primitive item enum changes
inside top-level `application/json` response arrays whose item enum was
previously closed.

A wider contract never proves that the newly permitted values are actually
returned at runtime. Findings only describe contract-level changes at the
`static_tool` evidence ceiling.

`complete` means only that supported inline primitive item enums on retained
`application/json` response arrays were compared within the documented subset;
an empty result never establishes API compatibility. `inconclusive` emits one
fixed code and suppresses all findings when either document is unsupported,
incomplete, malformed or ambiguous. Invalid, cyclic, non-JSON or oversized
graphs throw the fixed error `invalid or oversized input`.

## Supported subset

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), optional
plain object `requestBody` (ignored for response comparison) and required plain
object `responses`.

Response keys are exact three-digit HTTP status strings (`^[1-5][0-9]{2}$`).
`default`, range declarations (`2XX`), `$ref`, extensions and malformed status
keys are `inconclusive`. Inline responses may contain only `description`,
`content`, `headers` and `links`.

Response `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. `application/json` is matched
case-insensitively. When present, its `schema` must be present and inline.

For top-level response schemas with `type: 'array'`, tuple validation keywords
(`prefixItems`, `additionalItems`, `contains`, `unevaluatedItems`, or array
`items`) and composite branches (`oneOf`, `anyOf`, `allOf`, `not`, `$ref`) are
`inconclusive`. An `enum` directly on the array schema is kept distinct from
`items.enum` and is not treated as an item enum.

The `items` schema must be a plain object with only optional `type`
(`string`, `number`, `integer`, `boolean`, `null`) and optional `enum`. When
`enum` is present, it must be a non-empty array of unique JSON scalar values
(`string`, finite `number`, `boolean`, `null`). When `type` is declared on
`items`, every enum member must match that type.

## Comparison semantics and bounds

Operations match by exact `(path, method)` pair and responses match by exact
status string and `application/json` media type. Removed operations, removed
statuses, non-JSON media types, non-array responses, reordered enum members,
unchanged sets and narrowed sets produce no diagnostics. Unrelated request body
edits are ignored.

Values are compared by JSON scalar identity: `-0` normalizes to `0`, `1` and
`1.0` match, while `1` and `'1'`, `true` and `'true'`, and `null` and `'null'`
remain distinct.

- Member growth on a retained closed item enum emits
  `code: 'expanded-response-array-item-enum'` with `path`, `method`, `status`,
  `mediaType: 'application/json'`, `location: 'items'`, `addedValues`,
  `addedCount` and `evidenceLevel: 'static_tool'`.
- Removal of `enum` from a previously closed item enum emits a separate
  `code: 'removed-response-array-item-enum'` with `path`, `method`, `status`,
  `mediaType: 'application/json'`, `location: 'items'` and
  `evidenceLevel: 'static_tool'`.

Output order is deterministic across paths, methods, statuses and scalar values.
Inputs are never mutated. Error and diagnostic outputs never echo examples or
unsupported data.

Both inputs are bounded to 20,000 visited values, depth 16, 1,000 keys per
object or elements per array and 512 UTF-16 units per string or key. Outputs
are bounded to 100 `addedValues` per diagnostic (setting `valuesTruncated: true`
while preserving the exact `addedCount`) and 200 diagnostics per result (setting
`truncated: true`).

There is no network access, reference resolution, Spectral/OpenAPI diff
execution or integration with package exports, manifests, sandbox execution, CI
or UI.
