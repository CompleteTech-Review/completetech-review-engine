# Offline OpenAPI request example array counts

`compareOpenApiRequestExampleArrayCounts` is an internal offline sibling
comparator to `compareOpenApiResponseExampleFit` in `@ctr/evidence`. It compares
two caller-decoded JSON OpenAPI documents and reports when a retained inline
named `application/json` request example newly violates declared `minItems` or
`maxItems` bounds on a retained top-level array property.

A finding is reported once per valid-to-invalid crossing, whether the schema
bounds changed, the example array changed length, or both changed at once.
Diagnostics emit only coordinates and the applicable numeric limit; example
payloads, array elements, summaries and descriptions are never included.

`complete` means only that supported inline named request examples and top-level
array count bounds were compared within the documented subset; an empty result
never establishes full schema or API compatibility. `inconclusive` emits one
fixed code and suppresses all diagnostics when either document is unsupported,
incomplete, ambiguous, contains malformed/contradictory bounds, uses unsupported
composition or references, or would exceed the diagnostic output cap. Invalid,
cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), optional
plain object `responses` and optional plain object `requestBody`.

`requestBody` must be an inline plain object containing only optional string
`description`, optional boolean `required` and required plain object `content`.
`$ref` on `requestBody` is `inconclusive`.

`content` keys must be bare concrete media type tokens (`type/subtype`) without
parameters or wildcards, and duplicate spellings differing only by case are
`inconclusive`. `application/json` is matched case-insensitively. Its `schema`
must be an inline plain object with `type: 'object'`, plain object `properties`,
optional unique string array `required` and optional boolean
`additionalProperties`. Composition keywords (`oneOf`, `anyOf`, `allOf`, `not`)
and `$ref` on schemas, properties or `items` are `inconclusive`.

Each top-level property schema whose `type` is not `'array'` is ignored unless
it declares `minItems` or `maxItems` (which is `inconclusive`). Array property
schemas may contain only `type`, `items`, `minItems`, `maxItems`, `uniqueItems`
and `default`. When `minItems` or `maxItems` is present, it must be a
non-negative safe integer (`0` is valid and distinct from an omitted bound), and
`minItems` must not exceed `maxItems` (equal bounds such as `0 === 0` are
valid). Item schemas are not validated against array elements.

Named entries under `examples` with `$ref` or `externalValue` are treated as
unavailable and skipped without resolving URLs or references. Inline example
entries may contain only optional string `summary`, optional string
`description`, and optional plain object `value`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, media type matches
`application/json` case-insensitively, examples match by exact example name
within the operation (so identical names on different operations are compared
independently), and properties match by exact top-level property name.

Renamed examples, removed examples, missing properties in the example object,
non-array example values and preexisting mismatches (already invalid in
`before`) produce no diagnostic. Simultaneous edits that keep a property valid
produce no diagnostic; simultaneous edits that cross from valid to invalid
report the applicable `after` limit once.

Each finding contains:

- `code`: `'invalid-request-example-array-min-items'` or `'invalid-request-example-array-max-items'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `limit`: applicable `minItems` or `maxItems` integer from `after`
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, example name
and property. Inputs are not mutated.

This helper performs no parsing, I/O or provenance verification itself; it
assumes the caller supplies trustworthy decoded documents that already meet
repository provenance requirements before treating findings as `static_tool`
evidence. The evidence ceiling is `static_tool` and never implies that runtime
or client tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected. Output diagnostics are capped at 1,000 entries; exceeding the cap
returns `inconclusive`.

There is no item validation, no URL or `$ref` resolution, no general JSON
Schema validation, no network access and no integration with package exports,
manifests, execution, UI or policy.
