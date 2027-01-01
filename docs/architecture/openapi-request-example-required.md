# Offline OpenAPI request example required properties

`compareOpenApiRequestExampleRequired` is an internal offline comparator in
`@ctr/evidence`. It compares two caller-decoded JSON OpenAPI documents and
reports when a retained inline named JSON request example loses a required
top-level property after an operation changes.

The comparator separates two causes:

- `request-example-missing-newly-required-property`: a property is newly
  effectively required in `after` (added to `required`, or changed from
  `readOnly: true` to writable while listed in `required`) and absent from the
  retained example.
- `request-example-dropped-required-property`: a property was already
  effectively required and present in the `before` example (including explicit
  `null`), and is absent from the `after` example.

Diagnostics never copy example values, summaries or descriptions.

`complete` means only that supported inline named JSON request examples and
top-level required property sets were compared within the documented subset; an
empty result never establishes full schema or API compatibility. `inconclusive`
emits one fixed code and suppresses all diagnostics when either document is
unsupported, incomplete, ambiguous or uses composed schemas or unresolved
references. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.0.x` or `3.1.x`), `paths` and optional plain
object `info`. Path keys begin with `/` and contain only ASCII letters, digits
and `_ . / { } ~ -`. Path items contain only optional array `parameters` and the
eight lowercase HTTP method keys. Operations contain only optional array
`parameters`, optional string `operationId` (at most 128 characters), optional
plain object `responses` and optional plain object `requestBody`.

Request bodies contain only optional string `description`, optional boolean
`required` and plain object `content`. Media type keys must be bare concrete
`type/subtype` tokens without parameters or wildcards; duplicate spellings
differing only by case are `inconclusive`. Canonical lowercase
`application/json` and `*/*+json` media types are inspected. Other concrete
media types are bounded and skipped.

Each inspected media object must contain an inline `schema` with
`type: 'object'`, optional plain object `properties`, optional unique string
array `required`, optional boolean `additionalProperties`, optional string
`description` and optional string `title`. Combining `example` and `examples` on
the same media object is `inconclusive`. Composition keywords (`oneOf`,
`anyOf`, `allOf`, `not`, `if`, `then`, `else`, `dependentRequired`,
`dependentSchemas`, `dependencies`) and reference keywords (`$ref`,
`$dynamicRef`) on schemas or properties are `inconclusive`.

Properties with `readOnly: true` are excluded from the effective required set on
requests in both OpenAPI `3.0.x` and `3.1.x`. Non-boolean `readOnly` or
`writeOnly` values are `inconclusive`. `writeOnly: true` properties remain
required.

Named entries under `examples` must be inline plain objects containing only
optional string `summary`, optional string `description` and required plain
object `value` (including `{}`). Entries with `$ref`, `externalValue`, missing
`value` or non-object `value` are `inconclusive`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, media types match case-insensitively
after bare concrete validation, and examples match by exact example name.
Property presence uses `Object.hasOwn`, so explicit `null` counts as present and
inherited prototype keys (`toString`, `constructor`, `hasOwnProperty`) do not.

Pre-existing omissions (already effectively required and already absent in
`before`), removed or added operations, removed or added examples and non-JSON
media types produce no diagnostic.

Each finding contains:

- `code`: `'request-example-missing-newly-required-property'` or
  `'request-example-dropped-required-property'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: canonical lowercase media type
- `exampleName`: exact retained example name
- `property`: exact top-level property name
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, media type,
example name and property. Inputs are not mutated.

This helper performs no parsing, I/O, server execution or provenance
verification itself; it assumes the caller supplies trustworthy decoded
documents that already meet repository provenance requirements before treating
findings as `static_tool` evidence. The evidence ceiling is `static_tool` and
never implies that runtime, contract, or load tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored sections, are bounded to 20,000 visited
values, depth 16, 1,000 keys per object or elements per array and 512 UTF-16
units per string or key. Plain JSON objects and dense arrays are expected.

There is no URL or `$ref` resolution, no nested property or value-type
validation, no API server, no Spectral or OpenAPI diff execution, and no
integration with package exports, manifests, execution, UI or policy.
