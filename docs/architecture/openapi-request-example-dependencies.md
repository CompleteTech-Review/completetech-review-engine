# Offline OpenAPI 3.1 request example dependentRequired

`compareOpenApiRequestExampleDependencies` is an internal offline comparator in
`@ctr/evidence`. It compares two caller-decoded JSON OpenAPI 3.1 documents and
reports when a retained inline named `application/json` request example newly
violates a `dependentRequired` rule on a retained top-level object schema.

A finding is reported whether the schema's `dependentRequired` map changed
(including when the example itself is unchanged between revisions) or the
example changed to trigger a dependency without supplying the required sibling.
Each missing sibling property is reported once per `(path, method, mediaType,
exampleName)` with all triggering fields listed in code-unit order. Diagnostics
omit example values, summaries and descriptions so sensitive sample contents are
never echoed.

`complete` means only that supported inline named examples and top-level
`dependentRequired` rules were compared within the documented subset; an empty
result never establishes full schema or API compatibility. `inconclusive` emits
one fixed code and suppresses all diagnostics when either document is
unsupported, incomplete, ambiguous or uses unsupported composition or
references. Invalid, cyclic, non-JSON or oversized graphs throw the fixed error
`invalid or oversized input`.

## Supported subset and input assumptions

The document has `openapi` (`3.1.x`), `paths` and optional plain object
`info`. OpenAPI `3.0.x` documents are `inconclusive` because
`dependentRequired` is part of JSON Schema 2020-12 / OpenAPI 3.1. Path keys
begin with `/` and contain only ASCII letters, digits and `_ . / { } ~ -`.
Path items contain only optional array `parameters` and the eight lowercase HTTP
method keys. Operations contain only optional array `parameters`, optional
string `operationId` (at most 128 characters), optional plain object `responses`
and optional plain object `requestBody`.

Request body `content` keys must be bare concrete media type tokens
(`type/subtype`) without parameters or wildcards, and duplicate spellings
differing only by case are `inconclusive`. `application/json` is matched
case-insensitively. Its `schema` must be an inline plain object with
`type: 'object'`, optional plain object `properties`, optional unique string
array `required`, optional boolean `additionalProperties` and optional plain
object `dependentRequired`. Composition and conditional keywords (`oneOf`,
`anyOf`, `allOf`, `not`, `if`, `then`, `else`, `dependentSchemas`,
`dependencies`) and `$ref` on schemas are `inconclusive`.

Each entry in `dependentRequired` must map a trigger property name to an array
of unique required sibling property names (strings). Duplicate entries or
non-array values are `inconclusive`.

Named entries under `examples` with `$ref` or `externalValue` are treated as
unavailable and skipped without resolving URLs or references. Inline example
entries may contain only optional string `summary`, optional string
`description` and optional plain object `value`. Non-object inline example
values are `inconclusive`.

## Comparison semantics and evidence ceiling

Operations match by exact `(path, method)`, media type matches
`application/json` case-insensitively and examples match by exact example name.
Property presence uses `Object.hasOwn`, so `false`, `0`, `-0` and `null` all
count as present for both trigger properties and required siblings, while
inherited prototype keys do not.

Renamed, removed and added examples, absent triggers, corrected examples,
unrelated operations and preexisting missing siblings (already missing in
`before` for the same operation, media type and example) produce no diagnostic.

Each finding contains:

- `code`: `'missing-dependent-required-property'`
- `path`: exact path string
- `method`: lowercase HTTP method
- `mediaType`: `'application/json'`
- `exampleName`: exact retained example name
- `missingProperty`: exact missing sibling property name
- `triggeredBy`: sorted array of triggering property names present in the example
- `evidenceLevel`: `'static_tool'`

Output order is deterministic by code-unit order on path, method, example name,
missing property and triggering fields. Inputs are not mutated.

This helper performs no parsing, I/O, network retrieval or provenance
verification itself; it assumes the caller supplies trustworthy decoded
documents that already meet repository provenance requirements before treating
findings as `static_tool` evidence. The evidence ceiling is `static_tool` and
never implies that runtime or client tests ran.

## Bounds and non-goals

Both decoded inputs, including ignored or unavailable sections, are bounded to
20,000 visited values, depth 16, 1,000 keys per object or elements per array and
512 UTF-16 units per string or key. Plain JSON objects and dense arrays are
expected.

There is no URL or `$ref` resolution, no general JSON Schema validation, no
network access and no integration with package exports, manifests, execution, UI
or policy.
